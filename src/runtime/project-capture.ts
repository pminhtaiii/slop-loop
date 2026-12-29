/** Retain private inputs only for this Studio instance. Merge simultaneous replays before reading files. */
import { sep } from 'node:path';
import { readiness } from './project-readiness.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions, Project } from './project-library.ts';
import { snapshot, type ProjectSnapshot, type SnapshotPurpose } from './project-snapshot.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';

async function readPass(project: Project, purpose: SnapshotPurpose) {
  try {
    return await snapshot(project, false, purpose);
  } catch (error) {
    // A previously enumerated directory or file disappeared during the read.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT' && 'path' in error && typeof error.path === 'string' && error.path.startsWith(project.root + sep)) return undefined;
    throw error;
  }
}

export async function stableInput(initial: Project, current: () => Promise<Project | undefined>, options: ProjectOptions, purpose: SnapshotPurpose = 'capture'): Promise<ProjectSnapshot | undefined> {
  let project = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = await readPass(project, purpose);
    if (first) options.beforeCompare?.();
    const next = await current();
    if (!next) throw Error('EXPIRED');
    if (!first) {
      project = next;
      continue;
    }
    const second = await readPass(next, purpose);
    const final = await current();
    if (!final) throw Error('EXPIRED');
    if (first.stamp === second?.stamp && next.head === final.head) {
      options.onCapture?.(first.input);
      return first.input;
    }
    project = final;
  }
  return undefined;
}

export function captureHandler(library: ProjectLibrary, options: ProjectOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { check, replay } = readiness(library.checks, options.baseline);
  const inputs = new Map<string, { pending: Promise<ProjectSnapshot | undefined>; users: number }>();
  // Retain small receipts for this server lifetime. Evicted inputs can never be
  // recaptured under their previous operation key.
  const receipts = new Map<string, 'captured' | 'expired'>();
  return async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readBody(req);
    const checking = req.url === '/api/conversations/projects/readiness';
    if (
      req.method !== 'POST' ||
      (!checking && req.url !== '/api/conversations/projects/prepare') ||
      Array.isArray(body) ||
      !only(body, checking ? ['selection', 'requestId', 'choice'] : ['selection', 'requestId']) ||
      !idOf(body.requestId)
    )
      return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
    const choice = body.choice;
    if (choice !== undefined && choice !== 'pytest' && choice !== 'unittest') return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
    const project = await library.resolve(req, body.selection);
    if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
    const key = JSON.stringify([req.headers['x-studio-caller'], project.id, body.requestId]);
    if (receipts.get(key) === 'expired') return sendJson(res, 200, { ok: true, result: { status: 'expired' } });
    const prior = replay(key, choice);
    if (prior) return sendJson(res, 200, { ok: true, result: checking ? await prior : { status: 'prepared' } });
    let entry = inputs.get(key);
    if (!entry) {
      if (receipts.size >= 4096) return sendJson(res, 200, { ok: true, result: { status: 'capacity' } });
      if (inputs.size >= 16) {
        const idle = Array.from(inputs).find(([, item]) => !item.users);
        if (!idle) return sendJson(res, 200, { ok: true, result: { status: 'busy' } });
        receipts.set(idle[0], 'expired');
        inputs.delete(idle[0]);
      }
      receipts.set(key, 'captured');
      const pending = stableInput(project, () => library.resolve(req, body.selection), options);
      entry = { pending, users: 0 };
      inputs.set(key, entry);
    }
    entry.users++;
    let input: ProjectSnapshot | undefined;
    try {
      input = await entry.pending;
      if (!input) return sendJson(res, 200, { ok: true, result: { status: 'changed' } });
      const result = checking ? await check(key, input, async () => !!(await library.resolve(req, body.selection)), choice) : { status: 'prepared' };
      if (checking && result.status !== 'conflict' && replay(key)) inputs.delete(key);
      sendJson(res, 200, { ok: true, result });
    } finally {
      entry.users--;
      if (!entry.users && !input) {
        inputs.delete(key);
        receipts.delete(key);
      }
    }
  };
}

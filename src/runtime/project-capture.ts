/** Retain private inputs only for this Studio instance. Merge simultaneous replays before reading files. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectLibrary, ProjectOptions, Project } from './project-library.ts';
import { snapshot, type ProjectSnapshot } from './project-snapshot.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';

async function stableInput(initial: Project, current: () => Promise<Project | undefined>, options: ProjectOptions) {
  let project = initial;
  for (let attempt = 0; attempt < 2; attempt++) {
    const first = await snapshot(project);
    options.beforeCompare?.();
    const next = await current();
    if (!next) throw Error('EXPIRED');
    const second = await snapshot(next);
    const final = await current();
    if (!final) throw Error('EXPIRED');
    if (first.stamp === second.stamp && next.head === final.head) {
      options.onCapture?.(first.input);
      return first.input;
    }
    project = final;
  }
  return undefined;
}

export function captureHandler(library: ProjectLibrary, options: ProjectOptions): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const inputs = new Map<string, Promise<ProjectSnapshot | undefined>>();
  return async (req: IncomingMessage, res: ServerResponse) => {
    const body = await readBody(req);
    if (req.method !== 'POST' || req.url !== '/api/conversations/projects/prepare' || Array.isArray(body) || !only(body, ['selection', 'requestId']) || !idOf(body.requestId))
      return sendJson(res, 400, { ok: false, error: 'INVALID_INPUT' });
    const project = await library.resolve(req, body.selection);
    if (!project) return sendJson(res, 409, { ok: false, error: 'TARGET_UNAVAILABLE' });
    const key = JSON.stringify([req.headers['x-studio-caller'], project.id, body.requestId]);
    let pending = inputs.get(key);
    if (!pending) {
      if (inputs.size >= 16) throw Error('LIMIT');
      pending = stableInput(project, () => library.resolve(req, body.selection), options);
      void pending.catch(() => inputs.delete(key));
      inputs.set(key, pending);
    }
    if (!(await pending)) {
      inputs.delete(key);
      return sendJson(res, 200, { ok: true, result: { status: 'changed' } });
    }
    sendJson(res, 200, { ok: true, result: { status: 'prepared' } });
  };
}

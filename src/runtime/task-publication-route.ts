import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { ProjectLibrary, ProjectOptions } from './project-library.ts';
import { idOf, only, readBody, sendJson } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import { admitRepository } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { digest, ensure, taskLocation } from './task-state.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import { withTaskLock } from './task-lock.ts';
import { githubHost } from './task-publication-cli.ts';
import { localTarget, githubTarget } from './task-publication-destination.ts';
import { cleanCandidate } from './task-publication-candidate.ts';

const previews = new WeakMap<ProjectLibrary, Map<string, string>>();

function field(value: unknown, length: number, multiline = false) {
  if (value === undefined) return;
  ensure(
    typeof value === 'string' &&
      value.isWellFormed() &&
      value.trim() &&
      !containsCredential(value) &&
      Buffer.byteLength(value) <= length &&
      !value.includes('\0') &&
      (multiline || !/[\r\n]/u.test(value)),
  );
  return value;
}

/** A preview is scoped to one authenticated task and invalidated on replacement. No remote mutation is available here. */
export async function publicationRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body) && only(body, ['selection', 'taskId', 'intent', 'remote', 'base', 'head', 'title', 'description', 'binding']));
  const { selection, intent, binding } = body;
  const caller = req.headers['x-studio-caller'] ?? '';
  const taskId = idOf(body.taskId);
  ensure(typeof selection === 'string' && typeof caller === 'string' && taskId);
  const current = () => library.resolve(req, selection);
  const project = await current();
  ensure(project && options.taskSetup !== false && options.localDelivery?.permitted());
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const result = await withTaskLock(
    location.folder,
    async () => {
      const offer = await readLocalDelivery(location, project);
      ensure(offer);
      const active = previews.get(library) ?? new Map<string, string>();
      previews.set(library, active);
      const key = location.owner + taskId;
      if (binding !== undefined && binding !== active.get(key)) return { status: 'stale' };
      active.delete(key);
      if (intent !== 'draft') return { status: intent === 'local' ? 'local' : 'clarify' };
      const reports = offer.assessment?.reports;
      ensure(
        offer.checks.length &&
          reports?.length === 2 &&
          ['standards', 'spec'].every(role => reports.some(report => report.role === role && report.status === 'pass' && report.findings.every(item => item.severity !== 'error'))),
      );
      ensure(Number.isSafeInteger(offer.passed) && offer.passed >= 0 && offer.failed === offer.unrelated.length);
      const common = await admitRepository(project);
      ensure((await directRef(common, offer.branch)) === offer.commit);
      const title =
        field(body.title, 200) ??
        'Repair ' +
          offer.changes
            .map(change => change.path)
            .slice(0, 3)
            .join(', ')
            .slice(0, 150);
      const description = field(body.description, 4096, true) ?? 'Verified repair. ' + offer.passed + ' checks passed, ' + offer.failed + ' unrelated failures. Standards and Spec reviews passed.';
      const remote = field(body.remote, 100),
        base = field(body.base, 150),
        head = field(body.head, 150);
      const target = await localTarget(project.root, offer, { ...(remote ? { remote } : {}), ...(base ? { base } : {}), ...(head ? { head } : {}) });
      if (!target) return { status: 'destination' };
      const destination = await githubTarget(options.publication ?? githubHost, target);
      const candidate = await cleanCandidate(project.root, offer, destination.baseTip);
      ensure((await current())?.identity === project.identity && options.localDelivery?.permitted() && (await directRef(common, offer.branch)) === offer.commit);
      const value = {
        ...destination,
        ...candidate,
        title,
        description,
        taskId,
        draft: true,
        checks: offer.checks,
        passed: offer.passed,
        failed: offer.failed,
        unrelated: offer.unrelated,
        reviews: reports.map(({ role, status }) => ({ role, status })),
        inherited: offer.inherited,
      };
      const token = library.taskReceipt(selection, taskId, digest([randomUUID(), location.owner, project.identity, offer.binding, value]));
      if (active.size >= 1024) active.delete(active.keys().next().value ?? '');
      active.set(key, token);
      return { status: 'preview', ...value, binding: token };
    },
    true,
  );
  sendJson(res, 200, { ok: true, result });
}

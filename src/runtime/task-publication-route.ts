import { submit, type Approval } from './task-publication-submit.ts';
import { isolate, materialize } from './task-publication-scope.ts';
import { recheck } from './task-publication-checks.ts';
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

interface Pending {
  token: string;
  overlap?: string;
  approval?: Approval;
}
const previews = new WeakMap<ProjectLibrary, Map<string, Pending>>();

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

/** A preview is scoped to one authenticated task and invalidated on replacement. Approval consumes the exact prepared value under the same task lock. */
export async function publicationRoute(req: IncomingMessage, res: ServerResponse, library: ProjectLibrary, options: ProjectOptions): Promise<void> {
  const body = await readBody(req);
  ensure(req.method === 'POST' && !Array.isArray(body) && only(body, ['selection', 'taskId', 'intent', 'remote', 'base', 'head', 'title', 'description', 'binding', 'resolution']));
  const { selection, intent, binding } = body;
  const caller = req.headers['x-studio-caller'] ?? '';
  const taskId = idOf(body.taskId);
  ensure(typeof selection === 'string' && typeof caller === 'string' && taskId);
  const current = () => library.resolve(req, selection);
  const project = await current();
  ensure(project);
  const location = await taskLocation(options.directory, project, caller, { taskId });
  const result = await withTaskLock(
    location.folder,
    async () => {
      const active = previews.get(library) ?? new Map<string, Pending>();
      previews.set(library, active);
      const key = location.owner + taskId;
      const pending = active.get(key);
      const include = body.resolution === 'include';
      ensure(include || body.resolution === undefined);
      if ((binding !== undefined || include) && (!pending || binding !== pending.token || (include && !pending.overlap))) return { status: 'stale' };
      active.delete(key);
      ensure(options.taskSetup !== false && options.localDelivery?.permitted());
      const offer = await readLocalDelivery(location, project);
      ensure(offer);
      if (intent === 'approve') {
        if (!pending?.approval || binding !== pending.token || include) return { status: 'stale' };
        ensure(only(body, ['selection', 'taskId', 'intent', 'binding']));
        const approval = pending.approval;
        ensure(approval.selection === selection && approval.identity === project.identity && approval.receipt === digest(offer));
        return submit(options.publication ?? githubHost, project, offer, approval, async () => {
          ensure(options.taskSetup !== false && options.localDelivery?.permitted() && (await current())?.identity === project.identity);
          const receipt = await readLocalDelivery(location, project);
          ensure(receipt && digest(receipt) === approval.receipt);
        });
      }
      if (intent !== 'draft') return { status: intent === 'local' || intent === 'takeover' ? intent : 'clarify' };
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
      const description = field(body.description, 4096, true);
      const remote = field(body.remote, 100),
        base = field(body.base, 150),
        head = field(body.head, 150);
      const input = { ...(remote ? { remote } : {}), ...(base ? { base } : {}), ...(head ? { head } : {}) };
      const target = await localTarget(project.root, offer, input);
      if (!target) return { status: 'destination' };
      const destination = await githubTarget(options.publication ?? githubHost, target);
      const currentDelivery = async () => {
        ensure((await current())?.identity === project.identity && options.localDelivery?.permitted() && (await directRef(common, offer.branch)) === offer.commit);
      };
      let candidate: Awaited<ReturnType<typeof cleanCandidate>>;
      let verification;
      if (offer.parent === destination.baseTip && !offer.inherited) {
        if (include) return { status: 'stale' };
        candidate = await cleanCandidate(project.root, offer, destination.baseTip);
      } else {
        const scope = await isolate(project, offer, destination.baseTip);
        if ('reason' in scope) return { status: 'held', reason: scope.reason, path: scope.path };
        if (scope.overlap) {
          const overlap = digest([location.owner, offer.binding, project.identity, destination, scope.plan.commit, scope.overlap, title, description ?? null]);
          if (include) {
            if (!pending || pending.overlap !== overlap) return { status: 'stale' };
          } else {
            const token = library.taskReceipt(selection, taskId, digest([randomUUID(), 'include', overlap]));
            if (active.size >= 1024) active.delete(active.keys().next().value ?? '');
            active.set(key, { token, overlap });
            return { status: 'held', reason: 'overlap', subset: scope.overlap, binding: token };
          }
        } else if (include) return { status: 'stale' };
        await currentDelivery();
        candidate = await materialize(project.root, scope);
        verification = await recheck(options, location, offer, scope, currentDelivery, project.root);
      }

      ensure((await current())?.identity === project.identity && options.localDelivery?.permitted() && (await directRef(common, offer.branch)) === offer.commit);
      const value = {
        ...destination,
        ...candidate,
        title,
        description:
          description ?? 'Verified repair. ' + (verification ?? offer).passed + ' checks passed, ' + (verification ?? offer).failed + ' unrelated failures. Standards and Spec reviews passed.',
        taskId,
        draft: true,
        checks: offer.checks,
        passed: offer.passed,
        failed: offer.failed,
        unrelated: offer.unrelated,
        reviews: reports.map(({ role, status }) => ({ role, status })),
        inherited: offer.inherited,
        ...verification,
      };
      const token = library.taskReceipt(selection, taskId, digest([randomUUID(), location.owner, project.identity, offer.binding, value]));
      if (active.size >= 1024) active.delete(active.keys().next().value ?? '');
      active.set(key, {
        token,
        approval: {
          selection,
          identity: project.identity,
          receipt: digest(offer),
          input,
          destination,
          commit: value.commit,
          tree: value.tree,
          comparison: digest([value.history, value.diff]),
          title: value.title,
          description: value.description,
        },
      });
      return { status: 'preview', ...value, binding: token };
    },
    true,
  );
  sendJson(res, 200, { ok: true, result });
}

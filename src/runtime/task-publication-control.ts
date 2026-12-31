import { submit, type Approval } from './task-publication-submit.ts';
import { startWatch, watchStatus } from './task-pr-watch.ts';
import { isolate, materialize } from './task-publication-scope.ts';
import { recheck } from './task-publication-checks.ts';
import { randomUUID } from 'node:crypto';
import type { ProjectLibrary, ProjectOptions, Project } from './project-library.ts';
import { only } from './workspace-ui-repair-request.ts';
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
  watchMode?: 'monitor' | 'supervised' | 'automatic';
  assertApplicable?: () => Promise<void>;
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
export async function publication({
  library,
  options,
  project,
  caller,
  taskId,
  selection,
  body,
  current,
}: {
  library: ProjectLibrary;
  options: ProjectOptions;
  project: Project;
  caller: string;
  taskId: string;
  selection: string;
  body: Record<string, unknown>;
  current: () => Promise<Project | undefined>;
}): Promise<Record<string, unknown>> {
  const { intent, binding } = body;
  const location = await taskLocation(options.directory, project, caller, { taskId });
  if (intent === 'repair-preview' || intent === 'repair-approve' || intent === 'repair-commit' || intent === 'repair-push' || intent === 'repair-decline') {
    ensure(
      only(body, intent === 'repair-approve' ? ['selection', 'taskId', 'intent', 'binding', 'replies', 'resolutions'] : ['selection', 'taskId', 'intent', 'binding']) &&
        typeof binding === 'string' &&
        [body.replies, body.resolutions].every(v => v === undefined || typeof v === 'boolean'),
    );
    return watchStatus(library, location, { repair: intent, binding, current, project, location, replies: body.replies === true, resolutions: body.resolutions === true });
  }
  if (intent === 'disposition') {
    const { resolution } = body;
    ensure(
      only(body, ['selection', 'taskId', 'intent', 'binding', 'resolution']) && typeof binding === 'string' && /^[a-f0-9]{64}$/u.test(binding) && (resolution === 'accept' || resolution === 'decline'),
    );
    return watchStatus(library, location, { binding, resolution });
  }
  if (intent === 'watch-stop' || intent === 'watch-resume' || intent === 'watch-follow-up') {
    ensure(only(body, ['selection', 'taskId', 'intent', 'binding']) && typeof binding === 'string');
    return watchStatus(library, location, { intent, binding });
  }
  if (intent === 'watch') {
    ensure(only(body, ['selection', 'taskId', 'intent']));
    return watchStatus(library, location);
  }
  return withTaskLock(
    location.folder,
    async () => {
      const active = previews.get(library) ?? new Map<string, Pending>();
      previews.set(library, active);
      const key = location.owner + taskId;
      const pending = active.get(key);
      const remember = (next: Pending) => {
        if (active.size >= 1024) active.delete(active.keys().next().value ?? '');
        active.set(key, next);
      };
      const include = body.resolution === 'include';
      ensure(include || body.resolution === undefined);
      if ((binding !== undefined || include) && (!pending || binding !== pending.token || (include && !pending.overlap))) return { status: 'stale' };
      active.delete(key);
      ensure(options.taskSetup !== false && options.localDelivery?.permitted());
      const offer = await readLocalDelivery(location, project);
      ensure(offer);
      const watchMode = options.watch?.monitorOnly ? 'monitor' : options.watch?.handoff ? 'automatic' : 'supervised';
      const automaticHandoff = watchMode === 'automatic';
      if (intent === 'approve') {
        if (!pending?.approval || pending.watchMode !== watchMode || binding !== pending.token || include) return { status: 'stale' };
        ensure(only(body, ['selection', 'taskId', 'intent', 'binding']));
        const approval = pending.approval;
        ensure(approval.selection === selection && approval.identity === project.identity && approval.receipt === digest(offer));
        const result = await submit(options.publication ?? githubHost, project, offer, approval, async () => {
          ensure(options.taskSetup !== false && options.localDelivery?.permitted() && (await current())?.identity === project.identity);
          const receipt = await readLocalDelivery(location, project);
          ensure(receipt && digest(receipt) === approval.receipt);
          await pending.assertApplicable?.();
        });
        if (result.status === 'published')
          startWatch(
            library,
            options,
            {
              projectId: project.id,
              identity: project.identity,
              owner: location.owner,
              taskId,
              url: result.url,
              target: approval.destination,
              commit: approval.commit,
            },
            watchMode,
          );
        return result;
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
      let proof;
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
            remember({ token, overlap });
            return { status: 'held', reason: 'overlap', subset: scope.overlap, binding: token };
          }
        } else if (include) return { status: 'stale' };
        await currentDelivery();
        candidate = await materialize(project.root, scope);
        proof = await recheck(options, location, offer, scope, currentDelivery, project.root);
      }

      ensure((await current())?.identity === project.identity && options.localDelivery?.permitted() && (await directRef(common, offer.branch)) === offer.commit);
      const verification = proof?.summary;
      const value = {
        ...destination,
        ...candidate,
        title,
        description:
          description ?? 'Verified repair. ' + (verification ?? offer).passed + ' checks passed, ' + (verification ?? offer).failed + ' unrelated failures. Standards and Spec reviews passed.',
        taskId,
        draft: true,
        automaticHandoff,
        checks: offer.checks,
        passed: offer.passed,
        failed: offer.failed,
        unrelated: offer.unrelated,
        reviews: reports.map(({ role, status }) => ({ role, status })),
        inherited: offer.inherited,
        ...verification,
      };
      const token = library.taskReceipt(selection, taskId, digest([randomUUID(), location.owner, project.identity, offer.binding, value]));
      remember({
        token,
        ...(proof ? { assertApplicable: proof.assertApplicable } : {}),
        watchMode,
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
}

import { join } from 'node:path';
import { previewStart, currentPreview, type Preview } from './task-start-preview.ts';
import { digest, ensure, loadSetup, taskLocation } from './task-state.ts';
import { withWriterLock } from './task-lock.ts';
import { isolatedTask, type TaskSummary } from './task-workspace.ts';
import { existsSync } from 'node:fs';
import { vacantBranch, createIntegration } from './task-start-branch.ts';
import type { Project, ProjectOptions, ProjectLibrary } from './project-library.ts';
import { only } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import { inspectSource, type Source } from './task-start-source.ts';

interface Start {
  readonly library: ProjectLibrary;
  readonly options: ProjectOptions;
  readonly caller: string;
  readonly requestId: string;
  readonly selection: string;
  current(): Promise<Project | undefined>;
}
type Reply =
  | { status: 'denied' | 'held' | 'changed' }
  | { status: 'choose' | 'missing-main'; choices: readonly Source[] }
  | Preview
  | (TaskSummary & { branch: string; source: Source; receipt: string | undefined });

export async function startRoute(context: Start, body: Record<string, unknown>): Promise<Reply> {
  const { source, instruction } = body;
  const { options, current, library, selection, requestId, caller } = context;
  if (options.taskSetup === false || options.localDelivery?.permitted() !== true) return { status: 'denied' };
  if (
    !only(body, ['source', 'selection', 'requestId', 'instruction', 'approval', 'policy']) ||
    (source !== 'main' && source !== 'current' && source !== 'working' && source !== 'unspecified') ||
    typeof instruction !== 'string' ||
    (options.taskPipeline && !instruction.trim()) ||
    !instruction.isWellFormed() ||
    instruction.includes('\0') ||
    Buffer.byteLength(instruction) > 4096 ||
    containsCredential(instruction)
  )
    return { status: 'held' };
  const project = await current();
  if (!project) return { status: 'changed' };
  const resolved = await inspectSource(project, source);
  if (resolved.status !== 'resolved') return resolved;
  const { commit, observed } = resolved;
  const { taskId, start, preview } = previewStart({ library, selection, requestId, caller, project, instruction }, resolved);
  const { branch } = preview;
  if (!('approval' in body || 'policy' in body)) return preview;
  const matches = preview.policy ? !('approval' in body) && body.policy === preview.policy : !('policy' in body) && body.approval === preview.approval;
  if (!matches || !currentPreview(library, selection, requestId) || source !== resolved.source) return { status: 'changed' };
  return withWriterLock<Reply>(join(options.directory, 'start-' + project.id + '.writer'), async () => {
    const verify = async () => {
      const next = await current();
      ensure(next && next.identity === project.identity);
      ensure(start.source !== 'delivered');
      const recheck = await inspectSource(next, start.source);
      ensure(recheck.status === 'resolved' && recheck.observed === observed && digest(recheck.input) === digest(resolved.input));
      ensure((options.localDelivery?.automatic === true) === !!start.authority);
      ensure(currentPreview(library, selection, requestId) && options.taskSetup !== false && options.localDelivery?.permitted() === true);
      return recheck;
    };
    options.beforeCompare?.();
    if (!existsSync(join(options.directory, 'tasks', taskId))) await vacantBranch(project, branch);
    const checked = await verify();
    const result = await isolatedTask(project, checked.input, options, caller, { requestId }, current, {
      start,
      async create(id, baseline) {
        ensure(id === taskId);
        await vacantBranch(project, branch);
        const latest = await verify();
        await createIntegration(project, latest, taskId, commit, baseline);
      },
    });
    const location = await taskLocation(options.directory, project, caller, { taskId });
    const { intent } = await loadSetup(location, project);
    const receipt = options.taskPipeline ? library.taskReceipt(selection, taskId, intent.binding) : undefined;
    return { ...result, branch, source: resolved.source, receipt };
  });
}

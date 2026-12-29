import { digest, localPolicy, type IntegrationStart } from './task-state.ts';
import type { Project, ProjectLibrary } from './project-library.ts';
import type { Source } from './task-start-source.ts';

// Auto previews remain usable only while their initiating draft is current.
// The registry shares Studio's process-bound selection and 1024-draft lifetime.
const reservations = new WeakMap<ProjectLibrary, Map<string, AbortSignal>>();
export function reserveAutoPreview(library: ProjectLibrary, selection: string, requestId: string, signal: AbortSignal): void {
  const entries = reservations.get(library) ?? new Map<string, AbortSignal>();
  entries.set(JSON.stringify([selection, requestId]), signal);
  reservations.set(library, entries);
}
export function currentPreview(library: ProjectLibrary, selection: string, requestId: string): boolean {
  return !reservations.get(library)?.get(JSON.stringify([selection, requestId]))?.aborted;
}
interface PreviewContext {
  readonly library: ProjectLibrary;
  readonly selection: string;
  readonly requestId: string;
  readonly caller: string;
  readonly project: Project;
  readonly instruction: string;
}
export interface Preview {
  readonly status: 'preview';
  readonly source: Source;
  readonly commit: string;
  readonly branch: string;
  readonly approval?: string;
  readonly policy?: string;
}
/** Sign the observed state identically for manual choices and read-only Auto suggestions. */
export function previewStart(
  { library, selection, requestId, caller, project, instruction }: PreviewContext,
  { source, observed, checkout, commit, branch: current }: { source: Source; observed: string; checkout: string; commit: string; branch: string },
): { taskId: string; start: IntegrationStart; preview: Preview } {
  const taskId = digest([digest([project.id, caller]), requestId]);
  const branch = 'refs/heads/studio/' + taskId;
  const start: IntegrationStart = {
    source,
    branch,
    observed,
    checkout,
    instruction: digest(instruction),
    ...(library.localDelivery?.automatic === true ? { authority: localPolicy, sourceBranch: source === 'main' ? 'refs/heads/main' : current } : {}),
  };
  if (start.authority) {
    const policy = library.taskReceipt(selection, taskId, digest(['integration', start]));
    return { taskId, start, preview: { status: 'preview', source, commit, branch, policy } };
  }
  const approval = library.taskReceipt(selection, taskId, digest(['integration', start]));
  return { taskId, start, preview: { status: 'preview', source, commit, branch, approval } };
}

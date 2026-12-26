/** Transient per-task progress, visible only after the authenticated owner resolves the task. */
import type { Report } from './task-commit.ts';
import type { TaskLocation } from './task-state.ts';
const updates = new Map<string, Report>();
export function report(location: TaskLocation, value: Report): void {
  updates.set(location.folder, structuredClone(value));
}
export function progressReport(location: TaskLocation): Report | undefined {
  return updates.get(location.folder);
}
export function finishReport(location: TaskLocation): void {
  updates.delete(location.folder);
}

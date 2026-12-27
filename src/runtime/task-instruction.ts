/** Only trusted server configuration can create a task host. No browser permissions or filesystem paths. */
import type { TaskHost } from './task-host.ts';

export interface TaskInstruction {
  readonly instruction: string;
  readonly taskId: string;
  readonly projectId: string;
  readonly owner: string;
  readonly binding: string;
  readonly tree: string;
}

export type TaskIdentity = Omit<TaskInstruction, 'instruction'>;

export interface TaskPipeline {
  /** Side-effect-free construction only. The exclusive run claim must precede admission and execution. */
  bind(request: TaskInstruction): TaskHost | undefined;
  /** Read trusted task authority without re-admitting a repair. */
  restore?(identity: TaskIdentity): TaskHost | undefined;
}

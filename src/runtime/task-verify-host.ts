/** The trusted owner selects isolated checks and authorizes their exact inputs. No shell or paths to a checkout. */
import type { TaskFiles, Delta, Workflow, TaskRun } from './task-host.ts';
export interface Recipe {
  readonly recipe: string;
  readonly mandatory?: boolean;
  readonly environment: string;
  readonly dependencies: string;
  readonly selection: string;
}
export interface CheckPolicy {
  readonly id: string;
  readonly target: string;
  readonly checks: readonly Recipe[];
  readonly allowUnrelated: boolean;
  readonly retries: number;
  readonly timeoutMs: number;
}
export interface Failure {
  readonly test: string;
  readonly cause: string;
}
export type Phase = 'reproduce' | 'candidate' | 'compare';
export interface Inputs {
  readonly taskId: string;
  readonly binding: string;
  readonly tree: string;
  readonly delta: Delta;
  readonly state: Workflow;
}
export interface VerificationHost {
  readonly released: boolean;
  readonly policy: CheckPolicy;
  repair?(inputs: Inputs, failures: readonly string[]): Promise<TaskRun['run'] | undefined>;
  check(request: { readonly phase: Phase; readonly identity: string; readonly recipe: Recipe; readonly files: TaskFiles; readonly signal: AbortSignal }): Promise<unknown>;
  /** An owner must prove that the failure cannot depend on changed behavior. */
  independent(inputs: Inputs, failure: Failure, recipe: Recipe): boolean;
  assess(inputs: Inputs): 'ordinary' | 'sensitive' | 'unknown';
  /** Revalidate check permissions, plan, prior edit grants and the live policy for these exact inputs. */
  permitted(inputs: Inputs, action: Phase | 'commit' | 'retry', identity: string): boolean;
}

import { liveInvestigator } from './task-investigation.ts';
import { join } from 'node:path';
import { publishRecord } from './task-durable.ts';
import { hasSavedCoderTurn, settledAssignments } from './task-live-ledger.ts';
import type { RepairOwners } from './task-pipeline.ts';
import type { TaskFiles } from './task-host.ts';
import type { Phase } from './task-verify-host.ts';
import { configuration, authorized, admittedFiles } from './task-live-config.ts';
import { coderPlan } from './task-live-coder.ts';
import { canCorrect } from './task-live-sessions.ts';
import { review } from './task-live-review.ts';
import { isolated } from './task-live-runner.ts';
import { ensure } from './task-state.ts';

interface Services {
  fetch?: typeof fetch;
  check?(phase: Phase, files: TaskFiles): Promise<boolean>;
}
export function liveOwners(directory: string, env: Record<string, string | undefined>, services: Services = {}): RepairOwners | undefined {
  const config = env.STUDIO_LIVE_REVIEW;
  if (!config) return;
  const key = env.GROQ_API_KEY;
  if (!key?.trim()) return;
  try {
    configuration(config);
  } catch {
    throw Error('Invalid STUDIO_LIVE_REVIEW configuration');
  }
  const send = services.fetch ?? fetch;
  return {
    resolve(id) {
      const scope = configuration(config);
      const host = authorized(directory, id, config, scope);
      if (!host) return;
      return {
        released: true,
        assignment: {
          permitted: () => env.STUDIO_ASSIGNMENT_WORKTREES === '1' && env.STUDIO_INVESTIGATOR === '1' && host.current(),
          // The one approved source is unchanged. Leave room for diagnosis and both reviews.
          parallel: {
            settled: turns => settledAssignments(host, turns),
            maxCalls: Math.max(0, scope.calls - 3),
            independent: (a, b) => a.independentOf?.includes(b.id) === true && a.objective !== b.objective,
          },
        },
        review: review(host, key, send),
        ...(env.STUDIO_INVESTIGATOR === '1' ? { investigator: liveInvestigator(host, key, send, env.STUDIO_ASSIGNMENT_WORKTREES === '1' && scope.calls >= 5) } : {}),
        correction: {
          limit: Math.max(0, Math.floor(scope.calls / 3) - 1),
          permitted: a =>
            host.current() &&
            a.taskId === id.taskId &&
            a.projectId === id.projectId &&
            a.scope.length === 1 &&
            a.scope[0] === scope.source &&
            a.reviewFindings.reviewId === a.binding &&
            canCorrect(host, a.revision),
          async admit(assignment) {
            return this.permitted(assignment) ? coderPlan(host, key, send, assignment.reviewFindings) : undefined;
          },
        },
        async resumeChecks(checkpoint) {
          if (!host.current() || checkpoint.taskId !== id.taskId || checkpoint.projectId !== id.projectId || !checkpoint.state.evidence.includes(host.approval) || !hasSavedCoderTurn(host)) return;
          return { scope: [scope.source], state: () => checkpoint.state, authorize: (_, delta) => host.current() && !Object.keys(delta).length };
        },
        async admit(request, approved) {
          if (request.instruction !== scope.instruction || !host.current()) return;
          if (approved && env.STUDIO_INVESTIGATOR !== '1') return;
          const plan = coderPlan(host, key, send, undefined, approved);
          const { taskId, owner, projectId, tree, binding } = id;
          if (!approved) await publishRecord(join(directory, 'tasks', taskId), 'live-owner.json', JSON.stringify({ taskId, owner, projectId, tree, binding }));
          return plan;
        },
        verification: {
          released: true,
          policy: {
            id: host.approval,
            target: 'pytest',
            checks: [{ recipe: 'pytest', environment: scope.image, dependencies: 'locked', selection: scope.test, mandatory: true }],
            allowUnrelated: false,
            retries: 0,
            timeoutMs: 120000,
          },
          permitted: (inputs, action) =>
            host.current() &&
            (action !== 'commit' || (host.integration === true && env.STUDIO_LOCAL_DELIVERY === '1')) &&
            action !== 'retry' &&
            inputs.state.evidence.includes(host.approval) &&
            Object.keys(inputs.delta).every(path => path === scope.source),
          independent: () => false,
          // The ordinary path still runs the deterministic risk screen and checks the exact edit grant.
          assess: inputs =>
            host.integration &&
            host.automatic &&
            host.current() &&
            env.STUDIO_LOCAL_DELIVERY === '1' &&
            inputs.state.evidence.includes(host.approval) &&
            Object.keys(inputs.delta).every(path => path === scope.source)
              ? 'ordinary'
              : 'sensitive',
          async check({ phase, files, identity, recipe, signal }) {
            ensure(host.current());
            const allowed = Object.freeze(admittedFiles(scope, files));
            const pass = await (services.check ? services.check(phase, allowed) : isolated(scope, allowed, signal));
            ensure(host.current() && typeof pass === 'boolean');
            return { identity, recipe, passed: pass ? ['pytest'] : [], failed: pass ? [] : [{ test: 'pytest', cause: 'failure' }], stable: true };
          },
        },
      };
    },
  };
}

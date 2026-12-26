import { report } from './task-results.ts';
import { check, type Evidence } from './task-evidence.ts';
import { ensure, digest } from './task-state.ts';
import type { Progress, TaskContext } from './task-save.ts';
import type { CheckPolicy, Inputs, VerificationHost } from './task-verify-host.ts';

function selected(report: Evidence) {
  return [...report.passed, ...report.failed.map(f => f.test)].sort();
}

export async function evaluate(
  ctx: TaskContext,
  host: VerificationHost,
  policy: CheckPolicy,
  last: Progress,
  inputs: Inputs,
): Promise<{ results: Evidence[]; unrelated: string[]; regressions: string[]; passed: number; failed: number }> {
  const results: Evidence[] = [],
    unrelated: string[] = [],
    regressions: string[] = [];
  let passed = 0,
    failed = 0;
  for (const recipe of policy.checks) {
    const result = await check(ctx, host, policy, last, inputs, 'candidate', recipe);
    results.push(result);
    if (recipe === policy.checks[0]) ensure(result.passed.includes(policy.target) || result.failed.some(f => f.test === policy.target));
    passed += result.passed.length;
    failed += result.failed.length;
    if (!result.failed.length) continue;
    if (result.failed.every(f => f.test === policy.target)) {
      regressions.push(policy.target);
      continue;
    }
    const comparison = await check(ctx, host, policy, last, inputs, 'compare', recipe);
    results.push(comparison);
    ensure(digest(selected(comparison)) === digest(selected(result)));
    for (const failure of result.failed) {
      if (failure.test === policy.target || comparison.passed.includes(failure.test)) {
        regressions.push(failure.test);
        continue;
      }
      ensure(
        !recipe.mandatory &&
          policy.allowUnrelated &&
          comparison.failed.some(f => f.test === failure.test && f.cause === failure.cause) &&
          host.independent(structuredClone(inputs), structuredClone(failure), structuredClone(recipe)) === true,
      );
      unrelated.push(failure.test);
      report(ctx.location, { passed, failed, unrelated });
    }
  }
  return { results, unrelated, regressions, passed, failed };
}

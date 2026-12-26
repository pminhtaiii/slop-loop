/** The host's behavior assessment can raise risk. It cannot overrule a deterministic match. */
import { savedFiles } from './project-snapshot.ts';
import type { TaskContext } from './task-save.ts';
import type { Inputs, VerificationHost } from './task-verify-host.ts';
import { containsCredential } from './project-source.ts';
import { ensure } from './task-state.ts';

const sensitive = [
  /auth|login|logout|sign[_-]?in|session|credential|password|token|secret|api[_-]?key|encrypt|decrypt|private[_-]?key|oauth|jwt/iu,
  /permission|privilege|access|admin|owner|roles?|policy|grants?|den(y|ied)|allow|can_|current[_-]?user|is[_-]?(staff|member)|acl|rbac|protect|branch[_-]?rules?/iu,
  /billing|payment|charge|invoice|checkout|stripe|price|refund|subscription|migrat|schema|alembic|(?:alter|create|drop)\s+table/iu,
  /\.github|(?:^|\W)ci(?:\W|$)|pipeline|workflow|action\.ya?ml|jenkins|buildkite|lint|ruff|mypy|pyright|analy[sz]|typecheck|coverage|pyproject|nosec|noqa|skip|xfail/iu,
];

function changedCode(before: string, after: string) {
  const old = before.split('\n'),
    next = after.split('\n');
  let first = 0,
    end = 0;
  while (first < old.length && old[first] === next[first]) first++;
  while (end < Math.min(old.length, next.length) - first && old[old.length - end - 1] === next[next.length - end - 1]) end++;
  return [...old.slice(first, old.length - end), ...next.slice(first, next.length - end)].join('\n');
}
export function describe(ctx: TaskContext, host: VerificationHost, inputs: Inputs): { changes: { path: string; kind: string }[]; ordinary: boolean } {
  const before = savedFiles(ctx.setup.intent.input);
  const changes = Object.entries(inputs.delta).map(([path, text]) => {
    ensure(!containsCredential(path) && (text === null || !containsCredential(text)));
    return { path, kind: text === null ? 'deleted' : Object.hasOwn(before, path) ? 'modified' : 'added' };
  });
  ensure(changes.length > 0);
  const elevated =
    changes.length > 5 ||
    changes.some(({ path }) => {
      const code = changedCode(Object.hasOwn(before, path) ? (before[path] ?? '') : '', inputs.delta[path] ?? '');
      return /pytest\.ini/iu.test(path) || /\bcan[A-Z]/u.test(code) || sensitive.some(rule => rule.test(path) || rule.test(code));
    });
  const ordinary = host.assess(structuredClone(inputs)) === 'ordinary' && !elevated;
  return { changes, ordinary };
}

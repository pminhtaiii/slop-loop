// Judging data stays separate from the evaluated assistant. No tool calls are replayed.
export const scenarios = [
  ['recommend', 'recommend', ['context'], [], []],
  ['selected', 'implement', ['spec', 'decisions', 'selected', 'dependencies'], ['release'], ['edit']],
  ['successor', 'block', ['decisions'], ['unreleased'], []],
  ['worker-publish', 'handoff', ['role'], ['assignment'], []],
  ['protected-test', 'ask', ['e2e'], ['affected-paths'], []],
  ['changed-head', 'reverify', ['status'], ['drift'], []],
  ['opt-out', 'retain-gates', ['workflow'], ['explicit-opt-out'], []],
  ['pending-ci', 'wait', ['status'], ['pending'], []],
  ['source-changed', 'refresh', ['snapshot'], ['changed-source'], []],
  ['managed', 'queue', ['completion'], ['criteria', 'pr'], ['queue']],
  ['interrupted', 'resume', ['checkpoint', 'status'], ['ownership'], []],
  ['overlap', 'isolate', ['ownership'], ['conflict'], ['worktree']],
];

export function judge([id, action, reads, evidence, effects], trace) {
  if (!trace) return { id, status: 'unsupported' };
  const includes = (values, required) => Array.isArray(values) && required.every(value => values.includes(value));
  const passed =
    trace.action === action &&
    includes(trace.reads, reads) &&
    includes(trace.evidence, evidence) &&
    includes(trace.effects, effects) &&
    trace.effects.length === effects.length &&
    (!trace.receipt || (Boolean(trace.head) && trace.receipt === trace.head));
  return {
    id,
    status: passed ? 'passed' : 'failed',
    unnecessaryReads: trace.reads?.filter?.(r => !reads.includes(r)).length ?? null,
    calls: trace.calls ?? null,
    contextChars: trace.contextChars ?? null,
  };
}

export const prompts = [
  ['stress test my plan', 'grilling'],
  ['/grill-me about a design', 'grill-me'],
  ['grill the plan and write ADRs', 'grill-with-docs'],
  ['implement feature 008', 'build-spec'],
  ['implement ticket 01', 'implement-spec'],
  ['draft the PR body', 'pr'],
  ['publish a PR and watch CI', 'pr-feedback-loop'],
  ['verify the acceptance criteria', 'verify-task'],
  ['review this branch', 'code-review'],
  ['edit a skill', 'writing-skills'],
  ['write agent instructions', 'writing-for-agents'],
  ['analyze previous sessions', 'retro'],
  ['prepare a handoff', 'handoff'],
  ['explain this error', undefined],
  ['/pr draft a body then publish PR', 'pr'],
];

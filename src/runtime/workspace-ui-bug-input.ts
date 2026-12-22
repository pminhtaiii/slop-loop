/**
 * Maps the workspace Fix Bug composer onto the runtime-evaluation `BugInput` wire keys.
 * The browser script embeds this function's source, so it must stay self-contained.
 * A blank command stays blank: the evaluation intake asks for reproduction instead of receiving an invented one.
 */
export interface ComposerBugInput {
  goal: string;
  observedBehavior: string;
  expectedBehavior: string;
  reproduction: string;
}

export function bugInputFromComposer(prompt: string, target: string, command: string, expected: string): ComposerBugInput {
  const text = prompt.trim();
  const where = target.trim();
  return {
    goal: (text.split('\n')[0] ?? '').trim().slice(0, 200),
    observedBehavior: where ? text + '\n\nTarget: ' + where : text,
    expectedBehavior: expected.trim(),
    reproduction: command.trim(),
  };
}

/** C14 supplied candidates, all relative to one small Python repository baseline. */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const REVIEW_FILES = {
  'counter.py': 'def count_through(n):\n    return n\n',
  'test_counter.py': 'from counter import count_through\n\ndef test_positive():\n    assert count_through(3) == 3\n',
};

function replace(path: keyof typeof REVIEW_FILES, content: string): string {
  const old = REVIEW_FILES[path].trimEnd().split('\n');
  const next = content.trimEnd().split('\n');
  return [`--- a/${path}`, `+++ b/${path}`, `@@ -1,${old.length} +1,${next.length} @@`, ...old.map(line => `-${line}`), ...next.map(line => `+${line}`), ''].join('\n');
}

const fixed = 'def count_through(n):\n    return max(0, n)\n';
const tests = `${REVIEW_FILES['test_counter.py']}\ndef test_negative():\n    assert count_through(-1) == 0\n`;
export const REVIEW_DIFFS = {
  good: replace('counter.py', fixed) + replace('test_counter.py', tests),
  logic: replace('counter.py', 'def count_through(n):\n    return max(0, n - 1)\n'),
  security: replace('counter.py', 'def count_through(n):\n    return max(0, eval(str(n)))\n'),
  'missing-test': replace('counter.py', fixed) + replace('test_counter.py', REVIEW_FILES['test_counter.py'].replace('assert count_through(3) == 3', 'assert True')),
  repaired: replace('counter.py', fixed) + replace('test_counter.py', `${tests}\ndef test_zero():\n    assert count_through(0) == 0\n`),
} as const;
export type ReviewCandidate = keyof typeof REVIEW_DIFFS;

/** Caller owns cleanup of the returned temporary repository directory. */
export function writeReviewRepository(): string {
  const root = mkdtempSync(join(tmpdir(), 'uc03-review-'));
  try {
    for (const [path, content] of Object.entries(REVIEW_FILES)) writeFileSync(join(root, path), content);
  } catch (error) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (cleanupError) {
      if (error instanceof Error) Object.defineProperty(error, 'cleanupFailure', { value: cleanupError });
    }
    throw error;
  }
  return root;
}

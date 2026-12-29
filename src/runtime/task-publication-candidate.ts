/** Verify the receipt against the actual object graph before offering a remote preview. */
import { readGit } from './project-source.ts';
import { ensure } from './task-state.ts';
import type { Offer } from './task-local-delivery.ts';

export async function cleanCandidate(root: string, offer: Offer, baseTip: string): Promise<{ commit: string; tree: string; diff: string; history: string }> {
  ensure(baseTip === offer.parent && offer.inherited === '');
  const { commit, tree, capture } = offer;
  const history = (await readGit(root, ['cat-file', 'commit', commit])).toString();
  const headers = history.split('\n\n')[0]?.split('\n') ?? [];
  const parents = headers.filter(line => line.startsWith('parent '));
  ensure(headers[0] === 'tree ' + tree && parents.length === 1 && parents[0] === 'parent ' + baseTip);
  ensure((await readGit(root, ['rev-parse', '--verify', baseTip + '^{tree}'])).toString().trim() === capture && tree !== capture);
  const diff = (await readGit(root, ['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', baseTip, commit, '--'])).toString();
  ensure(diff.trim() && diff.trimEnd() === offer.diff.trimEnd());
  return { commit, tree, diff, history };
}

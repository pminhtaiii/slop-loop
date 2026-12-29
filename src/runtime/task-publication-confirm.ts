import type { GitHubTarget } from './task-publication-destination.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export function confirmedLink(response: unknown, target: GitHubTarget, commit: string): string | undefined {
  const { repository, accountId, account, repositoryId, head, base, baseTip } = target;
  function matches(value: unknown, ref: string, sha: string) {
    return (
      isObj(value) &&
      value.ref === ref &&
      value.sha === sha &&
      isObj(value.repo) &&
      value.repo.id === repositoryId &&
      typeof value.repo.full_name === 'string' &&
      value.repo.full_name.toLowerCase() === repository
    );
  }
  if (
    !isObj(response) ||
    response.draft !== true ||
    response.state !== 'open' ||
    !isObj(response.user) ||
    response.user.login !== account ||
    response.user.id !== accountId ||
    !matches(response.head, head, commit) ||
    !matches(response.base, base, baseTip)
  )
    return;
  const number = response.number;
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) return;
  const url = 'https://github.com/' + repository + '/pull/' + number;
  return typeof response.html_url === 'string' && response.html_url.toLowerCase() === url ? url : undefined;
}

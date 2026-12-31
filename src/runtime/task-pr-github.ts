/** Read a bounded GitHub inventory around two matching authenticated PR snapshots. */
import { isObj } from './workspace-ui-repair-request.ts';
import { ensure } from './task-state.ts';
import type { PublicationHost } from './task-publication-cli.ts';
import type { GitHubTarget } from './task-publication-destination.ts';
import { confirmedLink } from './task-publication-confirm.ts';
import { label } from './task-pr-policy.ts';
import { feedback, type Feedback } from './task-pr-reviews.ts';

export interface PullIdentity {
  readonly projectId: string;
  readonly identity: string;
  readonly taskId: string;
  readonly owner: string;
  readonly url: string;
  readonly target: GitHubTarget;
  readonly commit: string;
}

function sha(value: unknown): string {
  ensure(typeof value === 'string' && /^[a-f0-9]{40}$/u.test(value));
  return value;
}
export function positiveId(value: unknown): number {
  ensure(typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
  return value;
}

async function inspect(host: PublicationHost, identity: PullIdentity) {
  const { target, url } = identity;
  const user = await host.github('user');
  ensure(isObj(user) && user.login === target.account && user.id === target.accountId);
  const path = 'repos/' + target.repository;
  const repo = await host.github(path);
  ensure(
    isObj(repo) &&
      typeof repo.full_name === 'string' &&
      repo.full_name.toLowerCase() === target.repository &&
      repo.id === target.repositoryId &&
      repo.visibility === target.visibility &&
      !repo.disabled &&
      !repo.archived,
  );
  const pull = await host.github(path + '/pulls/' + url.split('/').at(-1));
  ensure(isObj(pull) && isObj(pull.head) && isObj(pull.base) && typeof pull.draft === 'boolean' && (pull.state === 'open' || pull.state === 'closed'));
  const head = sha(pull.head.sha),
    baseTip = sha(pull.base.sha);
  ensure(confirmedLink({ ...pull, state: 'open', draft: true }, { ...target, baseTip }, head) === url);
  return { head, baseTip, closed: pull.state === 'closed', draft: pull.draft, mergeable: pull.mergeable };
}

async function pages(host: PublicationHost, path: string, kind: 'workflows' | 'check_runs' | 'rules' | 'statuses'): Promise<Record<string, unknown>[]> {
  const result: Record<string, unknown>[] = [];
  const ids = new Set<number>();
  let total: number | undefined;
  for (let page = 1; page <= 10; page++) {
    const response = await host.github(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    let rows = response;
    if (kind === 'workflows' || kind === 'check_runs') {
      ensure(isObj(response) && typeof response.total_count === 'number' && Number.isSafeInteger(response.total_count) && response.total_count >= 0);
      total ??= response.total_count;
      ensure(total === response.total_count);
      rows = response[kind];
    }
    ensure(Array.isArray(rows) && rows.length <= 100);
    for (const row of rows as unknown[]) {
      ensure(isObj(row));
      // Branch rules are typed entries without a unique row ID.
      if (kind !== 'rules') {
        const id = positiveId(row.id);
        ensure(!ids.has(id));
        ids.add(id);
      }
      result.push(row);
    }
    if (rows.length < 100 || total === result.length) {
      ensure(total === undefined || total === result.length);
      return result;
    }
  }
  throw Error('INCOMPLETE_INVENTORY');
}

interface Required {
  name: string;
  producer?: string;
}
async function requirements(host: PublicationHost, target: GitHubTarget, baseTip: string) {
  const path = 'repos/' + target.repository;
  const ref = encodeURIComponent(target.base);
  const branch = await host.github(path + '/branches/' + ref);
  ensure(isObj(branch) && branch.name === target.base && isObj(branch.commit) && branch.commit.sha === baseTip && typeof branch.protected === 'boolean');
  const required: Required[] = [];
  function add(name: unknown, id?: unknown) {
    required.push({ name: label(name), ...(id == null || id === -1 ? {} : { producer: 'app:' + positiveId(id) }) });
  }
  if (branch.protected) {
    ensure(isObj(branch.protection) && isObj(branch.protection.required_status_checks));
    const { contexts, checks } = branch.protection.required_status_checks;
    ensure(Array.isArray(contexts));
    for (const name of contexts) add(name);
    if (checks !== undefined) {
      ensure(Array.isArray(checks));
      for (const item of checks as unknown[]) {
        ensure(isObj(item));
        add(item.context, item.app_id);
      }
    }
  }
  const rules = await pages(host, path + '/rules/branches/' + ref, 'rules');
  for (const rule of rules) {
    ensure(typeof rule.type === 'string' && rule.type !== 'workflows');
    if (rule.type !== 'required_status_checks') continue;
    ensure(isObj(rule.parameters) && Array.isArray(rule.parameters.required_status_checks));
    for (const item of rule.parameters.required_status_checks as unknown[]) {
      ensure(isObj(item));
      add(item.context, item.integration_id);
    }
  }
  return required;
}

export interface Inventory {
  readonly draft: boolean;
  readonly mergeable: boolean;
  readonly findings: Feedback[] | undefined;
  readonly status: 'complete';
  readonly head: string;
  readonly baseTip: string;
  readonly required: readonly Required[];
  readonly workflows: readonly number[];
  readonly runs: readonly Record<string, unknown>[];
  readonly statuses: readonly Record<string, unknown>[];
}

export async function inventory(host: PublicationHost, identity: PullIdentity, followUp = false): Promise<Inventory | { readonly status: 'ended' | 'handoff' | 'superseded' }> {
  const first = await inspect(host, identity);
  if (first.closed) return { status: 'ended' } as const;
  if (!first.draft && !followUp) return { status: 'handoff' };
  const { head, baseTip } = first;
  const path = 'repos/' + identity.target.repository;
  const commit = path + '/commits/' + head;
  const required = await requirements(host, identity.target, baseTip);
  const workflows = (await pages(host, path + '/actions/workflows', 'workflows'))
    .filter(row => {
      ensure(typeof row.state === 'string');
      return !row.state.startsWith('disabled_');
    })
    .map(row => positiveId(row.id));
  const runs = await pages(host, commit + '/check-runs?filter=latest', 'check_runs');
  const statuses = await pages(host, commit + '/statuses', 'statuses');
  const findings = await feedback(host, identity, head, baseTip);
  const last = await inspect(host, identity);
  if (last.closed) return { status: 'ended' } as const;
  if (!last.draft && !followUp) return { status: 'handoff' };
  if (first.draft !== last.draft || head !== last.head || baseTip !== last.baseTip) return { status: 'superseded' } as const;
  return { status: 'complete', head, baseTip, required, workflows, runs, statuses, findings, draft: last.draft, mergeable: first.mergeable === true && last.mergeable === true } as const;
}

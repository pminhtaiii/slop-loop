import { confirmedLink } from './task-publication-confirm.ts';
import type { Project } from './project-library.ts';
import type { Offer } from './task-local-delivery.ts';
import type { PublicationHost } from './task-publication-cli.ts';
import { githubTarget, localTarget, type GitHubTarget, type Destination } from './task-publication-destination.ts';
import { digest, ensure } from './task-state.ts';
import { admitRepository } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { readGit } from './project-source.ts';
import { patch } from './task-publication-scope.ts';

export interface Approval {
  readonly selection: string;
  readonly identity: string;
  readonly receipt: string;
  readonly input: Destination;
  readonly destination: GitHubTarget;
  readonly commit: string;
  readonly tree: string;
  readonly comparison: string;
  readonly title: string;
  readonly description: string;
}

type Result = { status: 'held' | 'push-rejected' | 'push-unknown' | 'pushed' | 'draft-rejected' | 'draft-unknown' } | { status: 'published'; url: string };
export async function submit(host: PublicationHost, project: Project, offer: Offer, approval: Approval, current: () => Promise<void>): Promise<Result> {
  const { destination, commit, tree, input, comparison } = approval;
  const root = project.root;
  async function validate(pushed?: string) {
    await current();
    const common = await admitRepository(project);
    ensure((await directRef(common, offer.branch)) === offer.commit);
    const history = (await readGit(root, ['cat-file', 'commit', commit])).toString();
    const headers = history.split('\n\n')[0]?.split('\n');
    ensure(headers?.[0] === 'tree ' + tree && headers.filter(line => line.startsWith('parent ')).join() === 'parent ' + destination.baseTip);
    ensure(digest([history, await patch(root, destination.baseTip, commit)]) === comparison);
    const local = await localTarget(root, offer, input);
    ensure(local && digest(await githubTarget(host, local, pushed)) === digest(destination));
    await current();
    ensure((await directRef(common, offer.branch)) === offer.commit);
    return common;
  }
  const { head, base, repository } = destination;
  ensure(host.push && host.draft);
  const common = await validate();
  const pushed = await host.push({ head, repository, common, commit }).catch(() => 'unknown');
  if (pushed !== 'created') return { status: pushed === 'rejected' ? 'push-rejected' : 'push-unknown' };
  // The lease succeeded. Missing readback must never erase that confirmed effect or authorize a draft.
  if (!(await validate(commit).catch(() => undefined))) return { status: 'pushed' };
  const draft = await host.draft(repository, { title: approval.title, body: approval.description, head, base, draft: true }).catch(() => undefined);
  if (draft?.status !== 'created') return { status: draft?.status === 'rejected' ? 'draft-rejected' : 'draft-unknown' };
  const url = confirmedLink(draft.pull, destination, commit);
  return url ? { status: 'published', url } : { status: 'draft-unknown' };
}

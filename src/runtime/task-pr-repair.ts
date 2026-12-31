/** Supervised correction decisions. Never accept a client-supplied edit, destination, or proof. */
import type { Project, ProjectOptions } from './project-library.ts';
import type { WatchRecord } from './task-pr-store.ts';
import { digest, ensure, type TaskLocation } from './task-state.ts';
import { readLocalDelivery } from './task-delivery-receipt.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { eligiblePath } from './project-source.ts';
import { prepareCorrection, type Correction } from './task-pr-correction.ts';
import type { Push, PushOutcome } from './task-publication-push.ts';
import { admitRepository } from './task-admission.ts';
import { githubHost } from './task-publication-cli.ts';
import { githubTarget, localTarget } from './task-publication-destination.ts';
import { confirmedLink } from './task-publication-confirm.ts';
export interface RepairCommand {
  repair: 'repair-preview' | 'repair-approve' | 'repair-decline' | 'repair-commit' | 'repair-push';
  binding: string;
  project: Project;
  location: TaskLocation;
  current: () => Promise<Project | undefined>;
  replies: boolean;
  resolutions: boolean;
}
export interface RepairSession {
  candidate?: Awaited<ReturnType<typeof prepareCorrection>>;
}
export interface RepairHost {
  apply(scope: Correction): Promise<unknown>;
  push(input: Push & { expected: string }): Promise<PushOutcome>;
  /** A previously diagnosed, bounded correction. Reading this description cannot dispatch work. */
  correction(head: string, files: string[]): string;
}
async function describe(record: WatchRecord, command: RepairCommand, options: ProjectOptions) {
  const { identity, observation } = record;
  const { head, baseTip, proposal } = observation;
  const host = options.watch?.repair;
  ensure(
    host && record.supervisedTip && !record.readOnly && !options.watch?.monitorOnly && isObj(proposal) && proposal.reportOnly === false && Array.isArray(proposal.groups) && typeof head === 'string',
  );
  const files = [
    ...new Set(
      proposal.groups.map((group: unknown) => {
        ensure(isObj(group) && typeof group.file === 'string' && eligiblePath(group.file) && !group.file.toLowerCase().startsWith('.github/workflows/'));
        return group.file;
      }),
    ),
  ].sort();
  const offer = await readLocalDelivery(command.location, command.project);
  ensure(offer && files.length > 0);
  const correction = host.correction(head, [...files]);
  ensure(/^[a-f0-9]{64}$/u.test(correction));
  const { repository, remote, account, base, head: branch } = identity.target;
  const scope = { head, baseTip, repository, remote, account, branch, base, checks: offer.checks, files, correction, evidence: proposal.binding, groups: proposal.groups };
  const token = digest([identity, scope, offer.binding]);
  return { ...scope, token, message: 'Studio verified repair ' + token };
}
export async function repair(
  record: WatchRecord,
  command: RepairCommand,
  options: ProjectOptions,
  observe: (record: WatchRecord) => Promise<void>,
  checkpoint: (record: WatchRecord) => Promise<void>,
  session: RepairSession,
  open: () => boolean,
): Promise<void> {
  const now = options.watch?.now ?? Date.now;
  const before = record.repair;
  delete record.repair;
  if (command.repair === 'repair-decline') {
    delete session.candidate;
    record.phase = 'rejected';
    record.history.push({ at: now(), event: 'declined' });
    return;
  }
  let unsentPush = false;
  try {
    const { identity } = record;
    const { project, location } = command;
    const transport = options.publication ?? githubHost;
    const host = options.watch?.repair;
    ensure(host && options.watch?.reconcile);
    async function permitted() {
      ensure(
        open() &&
          now() < record.started + record.windowMs &&
          !options.watch?.taskHold?.(identity.taskId) &&
          !options.watch?.monitorOnly &&
          options.taskSetup !== false &&
          options.localDelivery?.permitted() &&
          (await command.current())?.identity === identity.identity,
      );
    }
    await permitted();
    const original = await describe(record, command, options);
    async function target() {
      await permitted();
      const offer = await readLocalDelivery(location, project);
      ensure(offer);
      const local = await localTarget(project.root, offer, identity.target);
      ensure(local && local.repository === original.repository);
      const destination = await githubTarget(transport, local, original.head);
      ensure(digest(destination) === digest({ ...identity.target, baseTip: original.baseTip }));
      const prefix = 'repos/' + original.repository;
      const branch = await transport.github(prefix + '/branches/' + encodeURIComponent(original.branch));
      const pull = await transport.github(prefix + '/pulls/' + identity.url.split('/').at(-1));
      ensure(
        isObj(branch) &&
          branch.protected === false &&
          isObj(branch.commit) &&
          branch.commit.sha === original.head &&
          isObj(pull) &&
          pull.mergeable === true &&
          pull.draft === !record.followUp &&
          confirmedLink({ ...pull, draft: true }, destination, original.head) === identity.url,
      );
    }
    await observe(record);
    ensure(record.phase !== 'expired' && (await command.current())?.identity === record.identity.identity);
    const fresh = await describe(record, command, options);
    ensure(original.token === fresh.token);
    if (command.repair === 'repair-preview') {
      ensure(record.rounds < 3);
      await target();
      record.phase = 'approval';
      record.repair = { ...fresh, stage: 'repair' };
      return;
    }
    ensure(before?.token === fresh.token && command.repair === 'repair-' + (before.stage === 'repair' ? 'approve' : String(before.stage)));
    await target();
    const note = (event: string) => record.history.push({ event, at: now(), head: fresh.head });
    if (command.repair === 'repair-approve') {
      ensure(record.rounds < 3 && (!command.resolutions || command.replies));
      record.rounds++;
      record.phase = 'stopped';
      note('reserved repair ' + record.rounds);
      await checkpoint(record);
      const candidate = await prepareCorrection(host, command, options, fresh, permitted);
      session.candidate = candidate;
      record.repair = {
        ...fresh,
        stage: 'commit',
        replies: command.replies,
        resolutions: command.resolutions,
        diff: candidate.diff,
        commit: candidate.commit,
        tree: candidate.tree,
        proof: candidate.proof.summary,
      };
      record.phase = 'approval';
      note('verified and reviewed');
      return;
    }
    const candidate = session.candidate;
    ensure(candidate && candidate.commit === before.commit && candidate.tree === before.tree);
    if (command.repair === 'repair-commit') {
      record.phase = 'stopped';
      note('commit approved');
      await checkpoint(record);
      await candidate.commitExact();
      record.repair = { ...before, stage: 'push' };
      record.phase = 'approval';
      return;
    }
    ensure(command.repair === 'repair-push');
    await candidate.proof.assertApplicable();
    const common = await admitRepository(project);
    const findings = record.observation.findings;
    ensure(Array.isArray(findings));
    const addressed = new Map<string, { file: string; reason: string }>();
    for (const group of fresh.groups) {
      ensure(isObj(group) && typeof group.file === 'string' && typeof group.reason === 'string' && Array.isArray(group.sources));
      for (const source of group.sources) {
        ensure(isObj(source) && typeof source.id === 'string');
        addressed.set(source.id, { file: group.file, reason: group.reason });
      }
    }
    record.successor = {
      commit: candidate.commit,
      parent: fresh.head,
      tree: candidate.tree,
      passed: candidate.proof.summary.passed,
      reviews: candidate.proof.summary.reviews,
      evidence: candidate.proof.summary.evidence,
      replies: before.replies === true,
      resolutions: before.resolutions === true,
      findings: findings.flatMap((row: unknown) => {
        if (!isObj(row) || typeof row.id !== 'string' || typeof row.version !== 'string') return [];
        const correction = addressed.get(row.id);
        return correction ? [{ ...correction, id: row.id, version: row.version, ...(typeof row.thread === 'string' ? { thread: row.thread } : {}) }] : [];
      }),
    };
    delete session.candidate;
    record.phase = 'active';
    record.operation = { kind: 'push', id: digest([record.identity, candidate.commit, record.rounds]), head: candidate.commit, status: 'pending' };
    unsentPush = true;
    note('push approved');
    await checkpoint(record);
    await target();
    await permitted();
    unsentPush = false;
    const outcome = await host.push({ common, commit: candidate.commit, repository: fresh.repository, head: fresh.branch, expected: fresh.head }).catch(() => 'unknown');
    if (outcome === 'rejected') {
      delete record.operation;
      delete record.successor;
      record.phase = 'stopped';
      note('push rejected');
      return;
    }
    record.started = now();
    record.observation = { status: 'watching' };
    await observe(record);
    if (record.operation.status !== 'confirmed' || record.observation.head !== candidate.commit) {
      record.phase = 'ambiguous';
      record.operation.status = 'ambiguous';
    }
    note(record.operation.status);
  } catch {
    delete session.candidate;
    // A preflight refusal after the checkpoint is known not to have reached the remote.
    if (unsentPush) {
      delete record.operation;
      delete record.successor;
    }
    record.phase = record.operation?.status === 'pending' ? 'ambiguous' : 'stopped';
    record.history.push({ event: 'correction held', at: now() });
  }
}

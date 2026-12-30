// Bounded, offline projection of the existing assignment, Git, and PR records.
// Reads do not acquire locks, create directories or advance any workflow state.
import { parseArgs } from 'node:util';
import { basename, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { git, readJson, repository } from './agent-store.mjs';
import { readWorkerState } from './agent-context-resume.mjs';
import { samePath, resolveRoot } from './agent-context-common.mjs';
import { featureBranch } from './pr-conventions.mjs';
import { verifyReviewReceipt } from './pr-workflow-receipts.mjs';
import { recordVerificationReceipt, verificationSummary } from './verification-receipt.mjs';
import { bindings, candidateState, rosterDigest } from './session-checkpoint.mjs';
import { reviewAction, sourceState } from './session-review.mjs';

async function publication(repo, { branch, head, dirty }) {
  const result = { publication: 'missing', ci: 'unknown', merger: 'missing', review: 'missing', human: 'required' };
  if (!featureBranch.test(branch)) return result;
  const path = '.agent-work/pr-workflow/' + branch.slice(5) + '.json';
  result.record = path;
  let record;
  try {
    const file = resolve(repo.primary, path);
    if (!samePath(await realpath(file), file)) return { ...result, publication: 'linked' };
    record = await readJson(file);
  } catch (error) {
    return error.code === 'ENOENT' ? result : { ...result, publication: 'unavailable' };
  }
  if (record?.schemaVersion !== 1 || record.branch !== branch) return { ...result, publication: 'conflict' };
  const { verification, codeReview, publishedHead, status } = record;
  if (publishedHead) {
    result.pr = record.pr;
    result.publishedHead = publishedHead;
    result.publication = head === publishedHead && record.head === head && !dirty ? status : 'stale';
    if (result.publication === status && record.observation?.status === status) {
      result.ci = { WAITING_CI: 'pending', READY_FOR_HUMAN: 'passed', AWAITING_HUMAN_MERGE: 'passed' }[status] ?? (record.observation.failedChecks?.length ? 'failed' : 'unknown');
      if (result.ci === 'passed') result.human = 'pending';
    }
  }
  if (verification) {
    result.mergerEvidence = verification.receiptPath;
    result.merger = 'stale';
    if (!dirty && verification.head === head) {
      try {
        const readGit = (...args) => git(repo.root, ['--no-optional-locks', ...args]).stdout.trim();
        const { receiptPath, manifestPath, manifestSha256 } = verification;
        const checked = await recordVerificationReceipt({ root: repo.root, receiptPath, manifestPath, manifestSha256, git: readGit });
        if (checked.receiptSha256 !== verification.receiptSha256 || verificationSummary(checked).status !== 'passed') throw new Error('Changed or incomplete merger evidence.');
        result.merger = 'verified';
        result.mergerHash = verification.receiptSha256;
      } catch {
        result.merger = 'invalid';
      }
    }
  }
  if (codeReview) {
    result.review = 'stale';
    if (!dirty && codeReview.head === head) {
      try {
        await verifyReviewReceipt({ root: repo.root, review: codeReview, head });
        result.reviewId = JSON.stringify([codeReview.recordedAt, codeReview.reportHashes]);
        result.review = codeReview.optedOut ? 'opted-out' : 'verified';
      } catch {
        result.review = 'invalid';
      }
    }
  }
  return result;
}

export async function sessionStatus(repo, entry, entries, candidate = candidateState(repo.root)) {
  const { checkpoint, reviewScope: scope, owner, task, session, status, role, ownedPaths } = entry;
  const current = bindings(repo.root, entry);
  const drift = [];
  if (!checkpoint || checkpoint.version !== 1 || !checkpoint.at) drift.push('checkpoint-incomplete');
  else {
    if (checkpoint.head !== candidate.head) drift.push('head');
    if (checkpoint.branch !== candidate.branch) drift.push('branch');
    if (checkpoint.ownership !== current.ownership) drift.push('ownership');
    if (JSON.stringify(checkpoint.instructions) !== JSON.stringify(current.instructions)) drift.push('instructions');
  }
  if (current.instructions.includes(null)) drift.push('instructions-missing');
  if (!entry.checkout || !samePath(entry.checkout, repo.root)) drift.push('checkout');
  if (candidate.dirty) drift.push('dirty');
  const workers = [];
  const conflicts = [];
  for (const other of entries) {
    if (other === entry) continue;
    if (other.session === session && other.role === 'worker') workers.push([other.owner, other.task, other.status]);
    if (!other.checkout || !samePath(other.checkout, repo.root) || !['blocked', 'active'].includes(other.status)) continue;
    if ((other.role === 'coordinator' && role === 'coordinator') || other.ownedPaths?.some(path => ownedPaths?.includes(path))) conflicts.push(other.owner + '/' + other.task);
  }
  if (conflicts.length) drift.push('conflicting-assignment');
  if (checkpoint && checkpoint.roster !== rosterDigest(workers)) drift.push('workers-changed');
  const authorization = await sourceState(repo.root, scope?.approval);
  const snapshot = await sourceState(repo.root, scope?.snapshot, true);
  if (scope && authorization !== 'current') drift.push('approval-source');
  if (scope?.snapshot && snapshot !== 'current') drift.push('snapshot');
  if (scope?.optOut && (await sourceState(repo.root, scope.optOut)) !== 'current') drift.push('opt-out');
  const receipts = await publication(repo, candidate);
  if (['conflict', 'linked', 'unavailable'].includes(receipts.publication)) drift.push('publication');
  let nextAction = reviewAction(scope, candidate, receipts);
  if (nextAction === 'check-publication') {
    if (receipts.ci === 'pending') nextAction = 'wait-ci';
    if (receipts.ci === 'passed') nextAction = 'confirm-human-gates';
    if (receipts.ci === 'failed') nextAction = 'inspect-failure';
  }
  if (drift.length) nextAction = 'reconcile';
  if (status !== 'active') nextAction = status === 'blocked' ? 'resolve-blocker' : 'inspect-handoff';
  return {
    owner,
    task,
    session,
    status,
    role,
    ownedPaths: ownedPaths ?? [],
    candidate,
    event: checkpoint?.event ?? 'missing',
    selected: scope?.selected ?? [],
    integrated: scope?.integrated ?? [],
    remaining: scope?.selected.filter(id => !scope.integrated.includes(id)) ?? [],
    workers: workers.slice(0, 64),
    omitted: Math.max(0, workers.length - 64),
    liveness: 'unknown',
    conflicts,
    approval: scope?.approval.path,
    authorization,
    snapshot,
    snapshotPath: scope?.snapshot?.path,
    context: current.instructions.includes(null) ? 'missing' : drift.includes('instructions') ? 'changed' : checkpoint ? 'unchanged' : 'unknown',
    ...receipts,
    offline: true,
    drift,
    nextAction,
  };
}

export async function statusCommand(args) {
  const { values } = parseArgs({ args, options: { owner: { type: 'string' }, task: { type: 'string' }, root: { type: 'string' }, json: { type: 'boolean' }, guidance: { type: 'boolean' } } });
  if (!values.owner || !values.task) throw new Error('status requires --owner and --task.');
  const root = await resolveRoot(values.root);
  const { entries } = await readWorkerState(root);
  const matches = entries.filter(row => row.owner === values.owner && row.task === values.task);
  if (matches.length !== 1) throw new Error('Assignment missing or ambiguous. Inspect active-task list.');
  const report = await sessionStatus(await repository(root), matches[0], entries);
  // Only expose free-form assignment notes on explicit local request.
  if (values.guidance) {
    const brief = value =>
      String(value ?? '')
        .replace(/\s+/g, ' ')
        .slice(0, 240);
    const { summary, next, verification } = matches[0];
    report.guidance = { objective: brief(summary), next: brief(next), evidence: brief(verification) };
  }
  if (values.json) return console.log(JSON.stringify(report));
  const { candidate, owner, task, status, selected, remaining, workers, approval, snapshot, context, drift, nextAction } = report;
  const list = items => items.slice(0, 8).join(',') + (items.length > 8 ? '…' : '') || '-';
  console.log(
    [
      owner + '/' + task + ' ' + status + ' ' + candidate.branch + '@' + candidate.head + (candidate.dirty ? ' dirty' : ' clean'),
      ...(report.guidance ? ['Objective ' + report.guidance.objective, 'Saved next ' + report.guidance.next + ' evidence ' + report.guidance.evidence] : ['Private assignment notes: --guidance']),
      'Selected ' + list(selected) + ' remaining ' + list(remaining) + ' workers ' + (workers.length + report.omitted) + ' (liveness unknown)',
      'Owned ' + list(report.ownedPaths) + ' approval ' + (approval ?? 'missing') + ' ' + report.authorization + ' snapshot ' + snapshot + ' context ' + context,
      'Merger ' + report.merger + ' review ' + report.review + ' PR ' + (report.pr ?? '-') + ' ' + report.publication + ' CI ' + report.ci + ' human ' + report.human,
      'Evidence ' + (report.record ?? 'missing') + ' drift ' + list(drift) + ' next ' + nextAction + ' (offline, verify authority)',
    ].join('\n'),
  );
}

export function listEntries(entries, values) {
  const current = values.compact && !values.status ? new Set(['active', 'blocked', 'handed-off']) : null;
  return entries.filter(
    entry =>
      (!current || current.has(entry.status)) && (!values.owner || entry.owner === values.owner) && (!values.task || entry.task === values.task) && (!values.status || entry.status === values.status),
  );
}

export function printCompactEntries(entries) {
  const shown = entries.slice(0, 12);
  console.log(`Assignments: ${entries.length}`);
  if (!shown.length) console.log('  none');
  for (const entry of shown) {
    const checkout = entry.checkout ? ` in ${basename(entry.checkout)}` : '';
    const next = entry.next.replace(/\s+/g, ' ').trim();
    const summary = next.length > 120 ? `${next.slice(0, 119)}…` : next;
    console.log(`- ${entry.owner}/${entry.task} [${entry.status}; ${entry.role ?? 'coordinator'}]${checkout} — ${summary}`);
  }
  if (entries.length > shown.length) console.log(`  … ${entries.length - shown.length} more; add --owner, --task, or --status to narrow the list`);
  console.log('Use list without --compact for the complete JSON assignment records.');
}

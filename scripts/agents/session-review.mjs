// Session reviews are coordinator decisions. A status read can recommend a review,
// but only the locked "reviewing" transition claims it. No background dispatch.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { repoFile, samePath } from './agent-context-common.mjs';
import { validSnapshot } from './agent-context-snapshot.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const parseIds = text => {
  const ids = text.split(',');
  if (ids.length > 128 || ids.some(id => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) || ids.length !== new Set(ids).size) throw new Error('Supply up to 128 unique comma-separated ticket IDs.');
  return ids;
};

async function pin(root, path, snapshot = false) {
  const file = await repoFile(root, path, 'session source');
  const info = await stat(file);
  if (!info.isFile() || !info.size || info.size > 4_194_304) throw new Error('Use a nonempty session source of at most 4 MiB.');
  const bytes = await readFile(file);
  if (snapshot) {
    const value = JSON.parse(bytes.toString().replace(/^\uFEFF/, ''));
    if (!validSnapshot(value) || !samePath(value.root, root) || value.files.length > 256) throw new Error('Expected a source snapshot for this checkout with at most 256 files.');
    for (const source of value.files) {
      if ((await pin(root, source.path)).sha256 !== source.sha256) throw new Error('Stale session snapshot. Refresh before reuse.');
    }
  }
  return { path, sha256: digest(bytes) };
}

export async function sourceState(root, source, snapshot = false) {
  if (!source) return 'missing';
  try {
    return (await pin(root, source.path, snapshot)).sha256 === source.sha256 ? 'current' : 'stale';
  } catch {
    return 'unavailable';
  }
}

/** Only an explicit reselection can narrow the session. Retain earlier decisions for recovery. */
export async function updateSelection(root, entry, values, candidate, receipts) {
  const { selection, approval, integrated, event, snapshot } = values;
  if (![selection, approval, integrated, event, snapshot].some(Boolean)) return;
  if (entry.role !== 'coordinator' || !samePath(entry.checkout, root)) throw new Error('Session decisions require the assigned coordinator checkout.');
  if ([selection, integrated, event].filter(Boolean).length !== 1 || Boolean(approval) !== Boolean(selection || event === 'opt-out') || (snapshot && !selection))
    throw new Error('Use --selection with --approval and optional --snapshot, --integrated, --event reviewing, or --event opt-out with --approval.');
  const previous = entry.reviewScope;
  if (selection) {
    const decision = { selected: parseIds(selection), approval: await pin(root, approval), at: entry.updatedAt };
    const history = [...(previous?.history ?? []), decision];
    entry.reviewScope = { history, ...decision, integrated: [], ...(snapshot && { snapshot: await pin(root, snapshot, true) }) };
    // Repeating the same selection is a resume. Changed inputs invalidate the old claim.
    if (previous && scopeKey(previous) === scopeKey(entry.reviewScope)) entry.reviewScope = previous;
    return;
  }
  if (!previous) throw new Error('Record the approved session selection first.');
  if (event === 'opt-out') {
    previous.optOut = await pin(root, approval);
    return;
  }
  if (entry.status !== 'active' || candidate.dirty || !candidate.head || receipts.merger !== 'verified')
    throw new Error('Require active work and a clean candidate with passing merger evidence. Run record-verification first.');
  if (integrated) {
    const tickets = parseIds(integrated);
    if (tickets.some(id => !previous.selected.includes(id)) || previous.integrated.some(id => !tickets.includes(id)))
      throw new Error('Supply cumulative integrated tickets within the approved selection.');
    Object.assign(previous, { integrated: tickets, head: candidate.head, mergerHash: receipts.mergerHash });
    return;
  }
  if (event !== 'reviewing' || receipts.nextAction !== 'review') throw new Error('Cannot claim this review. Inspect agent-context status before dispatch.');
  previous.claimed = { head: candidate.head, scope: scopeKey(previous), prior: receipts.reviewId };
}

function scopeKey({ selected, approval, snapshot }) {
  return digest(JSON.stringify([[...selected].sort(), approval, snapshot]));
}

export function reviewAction(scope, candidate, receipts) {
  if (!scope) return 'check-scope';
  if (scope.selected.some(id => !scope.integrated.includes(id))) return 'continue-selection';
  if (scope.head !== candidate.head || receipts.merger !== 'verified' || receipts.mergerHash !== scope.mergerHash) return 'reverify-integration';
  if (scope.optOut) return 'confirm-opt-out';
  const claim = scope.claimed;
  if (claim?.head === candidate.head && claim.scope === scopeKey(scope)) {
    if (receipts.review === 'verified' && receipts.reviewId && claim.prior !== receipts.reviewId) return 'check-publication';
    return 'recover-review';
  }
  return 'review';
}

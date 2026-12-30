// The assignment row is the checkpoint. Its existing lock and atomic rename
// commit selection, status and recovery metadata together without a journal.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { atomicWrite, git, readJson, withLock } from './agent-store.mjs';
import { samePath } from './agent-context-common.mjs';
import { updateSelection } from './session-review.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const decisionFields = ['selection', 'approval', 'snapshot', 'integrated', 'event'];

export function candidateState(root) {
  const output = git(root, ['--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=normal']).stdout;
  const head = /^# branch\.oid ([a-f0-9]{40,64})$/m.exec(output)?.[1] ?? null;
  const branch = /^# branch\.head (.+)$/m.exec(output)?.[1] ?? null;
  return { head, branch, dirty: /^[^#\r\n]/m.test(output) };
}

export function bindings(root, entry) {
  const instructions = ['AGENTS.md', 'context/workflow.md'].map(path => {
    const source = resolve(root, path);
    const info = lstatSync(source, { throwIfNoEntry: false });
    return info?.isFile() && info.size <= 1_048_576 ? digest(readFileSync(source, 'utf8')) : null;
  });
  return {
    instructions,
    ownership: digest([entry.owner, entry.task, entry.checkout, entry.session, entry.ownedPaths, entry.role]),
  };
}

// Hash the entire roster independently of presentation limits or registry ordering.
export function rosterDigest(workers) {
  return digest(workers.map(row => JSON.stringify(row)).sort());
}

function saveCheckpoint(entry, root, candidate, event, entries) {
  const workers = entries.filter(other => other !== entry && other.role === 'worker' && other.session === entry.session);
  const previous = entry.checkpoint;
  entry.checkpoint = {
    version: 1,
    ...bindings(root, entry),
    ...candidate,
    event,
    at: entry.updatedAt,
    roster: rosterDigest(workers.map(worker => [worker.owner, worker.task, worker.status])),
    workers: workers.slice(0, 64).map(worker => [worker.owner, worker.task, worker.status]),
    omitted: Math.max(0, workers.length - 64),
    ...(previous?.published && { published: previous.published }),
  };
}

/** Called inside active-task's write lock before its atomic rename. */
export async function checkpointAssignment(repo, entries, command, values) {
  if (!['start', 'update', 'handoff', 'finish', 'reserve', 'bind'].includes(command)) return;
  const entry = entries.find(row => row.owner === values.owner && row.task === values.task);
  if (!entry?.session || (entry.checkout && !samePath(entry.checkout, repo.root))) {
    if (decisionFields.some(key => values[key])) throw new Error('Use the registered session checkout.');
    return;
  }
  const candidate = candidateState(repo.root);
  if (decisionFields.some(key => values[key])) {
    const { sessionStatus } = await import('./session-status.mjs');
    const report = values.integrated || values.event === 'reviewing' ? await sessionStatus(repo, entry, entries, candidate) : {};
    await updateSelection(repo.root, entry, values, candidate, report);
  }
  const event = entry.status === 'blocked' ? 'blocked' : values.integrated ? 'integration' : (values.event ?? command);
  saveCheckpoint(entry, repo.root, candidate, event, entries);
}

/** Never retry a successful remote publication because of a local checkpoint failure. */
export async function checkpointPublication(repo, record) {
  if (!repo.primary || !record.publishedHead) return;
  const store = resolve(repo.primary, '.agent-work/state');
  const path = resolve(store, 'active-tasks.json');
  try {
    const directory = await lstat(store);
    if (!directory.isDirectory() || !samePath(await realpath(store), store)) throw new Error('Invalid assignment store.');
    await withLock(resolve(store, 'active-task.lock'), async () => {
      const entries = await readJson(path);
      const matches = entries.filter(row => row.role === 'coordinator' && row.checkout && samePath(row.checkout, repo.root) && row.session && ['active', 'blocked'].includes(row.status));
      if (!matches.length) return;
      const candidate = candidateState(repo.root);
      if (matches.length !== 1 || candidate.head !== record.publishedHead || candidate.branch !== record.branch) throw new Error('Ambiguous publication checkpoint.');
      const [entry] = matches;
      entry.updatedAt = new Date().toISOString();
      saveCheckpoint(entry, repo.root, candidate, 'publication', entries);
      entry.checkpoint.published = candidate.head;
      await atomicWrite(path, JSON.stringify(entries, null, 2) + '\n');
    });
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Published, but session checkpoint unavailable. Inspect agent-context status and refresh active-task progress. Do not republish.');
  }
}

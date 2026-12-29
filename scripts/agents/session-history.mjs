// Read-only Codex rollout access. Raw records stay inside the caller's private process.
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

export const sessionsDirectory = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

async function* files(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) yield path;
  }
}
function project(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return;
  const path = resolve(cwd);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}
function scope(meta, root) {
  if (!meta || typeof meta.id !== 'string' || !meta.id.trim() || !project(meta.cwd)) return 'malformed';
  if (project(meta.cwd) !== project(resolve(root))) return 'unrelated';
  if (meta.parent_thread_id || meta.agent_role || meta.source?.subagent !== undefined || /^subagent/i.test(meta.source)) return 'child';
  return 'root';
}
function decode(line) {
  try {
    const row = JSON.parse(line);
    if (typeof row?.type === 'string' && row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)) return row;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
}

// Validate identity again while reading. A second header may denote another thread.
async function inspect(path, root, selected, consumer) {
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let line = 0,
    id,
    complete = false,
    endedAt = 0;
  const gaps = [];
  let sink;
  try {
    for await (const raw of lines) {
      line++;
      const row = decode(raw);
      if (line === 1) {
        if (row?.type !== 'session_meta') return { reason: 'malformed' };
        const reason = scope(row.payload, root);
        if (reason !== 'root') return { reason };
        if (typeof row.payload.source !== 'string' || !row.payload.source.trim()) return { reason: 'malformed' };
        id = row.payload.id;
        if (selected && !selected.has(id)) return { reason: 'unselected' };
        sink = consumer();
        continue;
      }
      if (!row) {
        gaps.push(line);
        continue;
      }
      if (row.type === 'session_meta') return { id, reason: 'ambiguous' };
      if (row.type === 'event_msg') {
        const type = row.payload.type;
        if (type === 'task_complete') {
          complete = true;
          endedAt = Date.parse(row.timestamp) || 0;
        } else if (['task_started', 'turn_started', 'turn_aborted', 'user_message'].includes(type)) complete = false;
      }
      if (row.type === 'response_item' && row.payload.role === 'user') complete = false;
      sink.add(row, line);
    }
  } finally {
    input.destroy();
  }
  if (!id) return { reason: 'malformed' };
  return { id, status: complete && !gaps.length ? 'complete' : 'incomplete', endedAt, gaps, value: sink.finish() };
}

/** Stream one object per matching root thread. Duplicate identities invalidate every copy. */
export async function scan({ root = process.cwd(), sessions = sessionsDirectory, threads, consumer }) {
  const selected = threads && new Set(threads);
  const results = new Map();
  const exclusions = {};
  const exclude = reason => {
    exclusions[reason] = (exclusions[reason] ?? 0) + 1;
  };
  try {
    for await (const path of files(sessions)) {
      const item = await inspect(path, root, selected, consumer);
      if (!item.id) exclude(item.reason);
      else if (results.has(item.id)) results.set(item.id, { reason: 'ambiguous' });
      else results.set(item.id, item);
    }
  } catch (error) {
    if (!['ENOENT', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    return { results: new Map(), exclusions: { unavailable: 1 } };
  }
  for (const id of selected ?? []) if (!results.has(id)) exclude('missing');
  for (const [id, item] of results)
    if (item.reason) {
      exclude(item.reason);
      results.delete(id);
    }
  return { results, exclusions };
}

function transcript() {
  const records = [];
  const lines = [];
  return {
    add(row, line) {
      records.push(row);
      lines.push(line);
    },
    finish: () => ({ records, lines }),
  };
}

/** reader(thread) must return a trusted host envelope {id,cwd,records,source?,parent_thread_id?}.
 * A failed read falls back to exact local identity. The CLI accepts an already observed result. */
export async function recover({ root = process.cwd(), sessions, thread, reader, observed = 'unavailable' }) {
  if (typeof thread !== 'string' || !thread.trim() || !['healthy', 'malformed', 'unavailable'].includes(observed)) throw new Error('Invalid history request');
  let primary = observed;
  if (reader) {
    try {
      const host = await reader(thread);
      if (host?.id === thread && scope(host, root) === 'root' && Array.isArray(host.records) && host.records.length)
        return { source: 'primary', primary: 'healthy', status: 'available', records: host.records };
      primary = 'unavailable';
    } catch (error) {
      primary = error?.code === 'SQLITE_CORRUPT' || error?.code === 11 || /database disk image is malformed/i.test(error?.message) ? 'malformed' : 'unavailable';
    }
  } else if (primary === 'healthy') return { source: 'primary', primary, status: 'reported', records: [], next: 'Use the verified host result.' };
  const { results, exclusions } = await scan({ root, sessions, threads: [thread], consumer: transcript });
  const match = results.get(thread);
  if (!match)
    return {
      source: 'none',
      primary,
      status: exclusions.ambiguous ? 'ambiguous' : exclusions.unavailable ? 'unavailable' : 'missing',
      exclusions,
      records: [],
      next: 'Confirm the exact checkout, thread and Codex profile. Ask host support for a verified export if still unresolved.',
    };
  return {
    source: 'rollout',
    primary,
    status: match.status,
    gaps: match.gaps,
    ...match.value,
    next: 'Use only observed records. Missing turns may be unrecoverable. Recheck the primary reader separately.',
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { root: { type: 'string' }, thread: { type: 'string' }, reader: { type: 'string' }, sessions: { type: 'string' } } });
    if (!values.reader) throw new Error('Reader result required');
    const { records, lines, ...diagnostic } = await recover({ root: values.root, sessions: values.sessions, thread: values.thread, observed: values.reader });
    console.log(JSON.stringify({ ...diagnostic, recordCount: records.length, firstLine: lines?.[0], lastLine: lines?.at(-1) }));
    if (diagnostic.source === 'none') process.exitCode = 1;
  } catch {
    console.error('Check local read access and arguments: --thread ID --reader healthy|malformed|unavailable [--root CHECKOUT] [--sessions DIRECTORY]');
    process.exitCode = 2;
  }
}

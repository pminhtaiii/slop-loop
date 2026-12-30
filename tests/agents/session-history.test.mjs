import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recover } from '../../scripts/agents/session-history.mjs';

const thread = 'thread-1';
const root = process.cwd();
const meta = { type: 'session_meta', payload: { id: thread, cwd: root, source: 'cli' } };
const event = type => ({ type: 'event_msg', payload: { type } });
async function fixture(t) {
  const sessions = await mkdtemp(join(tmpdir(), 'history-'));
  t.after(() => rm(sessions, { recursive: true, force: true }));
  const add = (name, ...lines) => writeFile(join(sessions, 'rollout-' + name + '.jsonl'), lines.map(row => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n'));
  return { add, read: reader => recover({ root, thread, sessions, reader }) };
}

test('healthy host reader wins without examining local duplicates', async t => {
  const { read, add } = await fixture(t);
  await add('one', meta);
  await add('two', meta);
  const result = await read(async () => ({ id: thread, cwd: root, records: [event('task_complete')] }));
  assert.equal(result.source, 'primary');
  assert.equal(result.records.length, 1);
});

test('malformed host falls back in file order, reporting gaps and truncated final turns', async t => {
  const { read, add } = await fixture(t);
  await add('one', meta, event('task_started'), '{', event('user_message'), '{"truncated":');
  const result = await read(async () => {
    throw new Error('database disk image is malformed');
  });
  assert.equal(result.primary, 'malformed');
  assert.equal(result.source, 'rollout');
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.gaps, [3, 5]);
  assert.deepEqual(
    result.records.map(x => x.payload.type),
    ['task_started', 'user_message'],
  );
});

test('missing, child, other project, unrelated thread and ambiguous history are never substituted', async t => {
  const { read, add } = await fixture(t);
  for (const [name, patch] of Object.entries({ child: { source: { subagent: {} } }, project: { cwd: join(root, 'other') }, other: { id: 'other' } })) {
    await add(name, { ...meta, payload: { ...meta.payload, ...patch } }, event('task_complete'));
  }
  assert.equal((await read()).status, 'missing');
  await add('one', meta, event('task_complete'));
  assert.equal((await read()).status, 'complete');
  await add('two', meta, event('task_complete'));
  const result = await read();
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.records.length, 0);
  assert.ok(result.next);
});

test('an identity change within a rollout invalidates the entire selection', async t => {
  const { read, add } = await fixture(t);
  await add('mixed', meta, event('task_complete'), { ...meta, payload: { ...meta.payload, id: 'other' } });
  assert.equal((await read()).status, 'ambiguous');
});
test('host and fallback diagnostics never confuse unavailable storage with a verified read', async t => {
  const { read, add } = await fixture(t);
  const empty = await recover({ root, thread, sessions: join(root, 'not-a-session-store'), observed: 'malformed' });
  assert.equal(empty.status, 'unavailable');
  assert.equal(empty.primary, 'malformed');
  await add('root', meta, event('task_complete'));
  const fallback = await read(async () => ({ id: 'other', cwd: root, records: [event('user_message')] }));
  assert.equal(fallback.source, 'rollout');
  assert.equal(fallback.records[0].payload.type, 'task_complete');
});

import { execFileSync } from 'node:child_process';

test('CLI preserves the observed host result without invoking a string as a reader', async t => {
  for (const reader of ['healthy', 'malformed']) {
    const sessions = await mkdtemp(join(tmpdir(), 'empty-'));
    t.after(() => rm(sessions, { recursive: true }));
    await writeFile(join(sessions, 'rollout-test.jsonl'), [meta, event('task_complete')].map(row => JSON.stringify(row)).join('\n'));
    const result = JSON.parse(execFileSync(process.execPath, ['scripts/agents/session-history.mjs', '--sessions', sessions, '--reader', reader, '--thread', thread]));
    assert.equal(result.primary, reader);
    assert.equal(result.source, reader === 'healthy' ? 'primary' : 'rollout');
  }
});

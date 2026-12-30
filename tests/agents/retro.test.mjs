import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { report, record } from '../../scripts/agents/retro.mjs';

const event = (type, fields = {}) => ({ type: 'event_msg', payload: { type, ...fields } });
const item = (type, fields = {}) => ({ type: 'response_item', payload: { type, ...fields } });
const call = (call_id, cmd) => item('function_call', { call_id, name: 'exec_command', arguments: JSON.stringify({ cmd }) });
const out = (call_id, output) => item('function_call_output', { call_id, output });
const done = day => ({ ...event('task_complete'), timestamp: '2026-11-0' + day + 'T12:00:00Z' });
async function fixture(t) {
  const sessions = await mkdtemp(join(tmpdir(), 'private-project-'));
  t.after(() => rm(sessions, { recursive: true, force: true }));
  const add = (file, id, rows, extra = {}) =>
    writeFile(
      join(sessions, 'rollout-' + file + '.jsonl'),
      [{ type: 'session_meta', payload: { id, cwd: sessions, source: 'cli', ...extra } }, ...rows].map(v => (typeof v === 'string' ? v : JSON.stringify(v))).join('\n'),
    );
  return { add, options: { root: sessions, sessions, last: 10 } };
}
test('reject ambiguous, partial and unrelated samples and report missing data privately', async t => {
  const { add, options } = await fixture(t);
  await add('one', 'secret-id', [done(1)]);
  await add('two', 'secret-id', [done(1)]);
  await add('bad', 'other', ['{', done(1)]);
  await add('uncertain', 'uncertain', [done(1)], { source: null });
  await add('child', 'worker', [done(1)], { source: { subagent: {} } });
  await add('else', 'else', [done(1)], { cwd: tmpdir() });
  await add('unfinished', 'more', [event('task_started')]);
  await add('ok', 'ok', [done(1)]);
  const result = await report(options);
  assert.deepEqual(result.exclusions, { ambiguous: 1, incomplete: 2, child: 1, unrelated: 1, malformed: 1 });
  assert.equal(result.sample, 1);
  assert.equal(result.totals.tokens, null);
  assert.equal((await report({ ...options, threads: ['missing'] })).exclusions.missing, 1);
});
test('count executions, known failures, waits and usage without leaking identifiers or commands', async t => {
  const { add, options } = await fixture(t);
  await add('one', 'secret-id', [
    event('user_message', { message: 'spawn_agent gh pr checks super-secret' }),
    item('message', { role: 'user', content: [{ text: 'spawn_agent' }] }),
    event('context_compacted'),
    { type: 'compacted', payload: { message: 'super-secret' } },
    event('token_count', { info: { total_token_usage: { total_tokens: 5 } } }),
    call('1', 'Get-Content super-secret'),
    out('1', 'Process exited with code 1\nOutput: super-secret'),
    call('2', 'Get-Content super-secret'),
    out('2', 'Process exited with code 0\nOutput: truncated output'),
    call('3', 'gh pr checks 3'),
    out('3', 'Process exited with code 0'),
    call('4', 'node --test tests/foo'),
    out('4', 'Process exited with code 1'),
    item('custom_tool_call', { name: 'apply_patch', input: 'super-secret' }),
    call('5', 'node --test tests/foo'),
    out('5', 'Process exited with code 0'),
    item('function_call', { name: 'spawn_agent', call_id: 'a' }),
    out('a', '{"agent_id":"super-secret"}'),
    { ...item('function_call', { name: 'wait_agent', call_id: 'w' }), timestamp: '2026-11-01T10:00:00Z' },
    { ...out('w', 'ready'), timestamp: '2026-11-01T10:00:05Z' },
    event('user_message', { message: 'change this' }),
    event('token_count', { info: { total_token_usage: { total_tokens: 15 } } }),
    done(1),
  ]);
  const result = await report({ ...options, threads: ['secret-id', 'secret-id'] });
  assert.equal(result.sample, 1);
  const m = result.totals;
  assert.deepEqual(
    [m.calls, m.compactions, m.failedCommands, m.retries, m.repeatedReads, m.ciPolls, m.truncations, m.workerLaunches, m.waitMs, m.tokens, m.followUps, m.verifications, m.repairs],
    [8, 1, 2, 2, 1, 1, 1, 1, 5000, 15, 1, 2, 1],
  );
  assert.ok(m.outputChars > 0);
  assert.doesNotMatch(JSON.stringify(result), /secret|private-project|Get-Content|exec_command/i);
});
test('keep a fixed local baseline, compare like tasks and suppress duplicate snapshots', async t => {
  const { add, options } = await fixture(t);
  const state = join(options.root, 'local.json');
  await add('one', 'before', [call('a', 'node --test foo'), out('a', 'Process exited with code 1'), done(1)]);
  assert.equal((await record(options, state)).sample, 1);
  const initial = await readFile(state, 'utf8');
  assert.equal(await record(options, state), null);
  assert.equal(await readFile(state, 'utf8'), initial);
  await add('two', 'after', [call('a', 'node --test bar'), out('a', 'Process exited with code 0'), done(2)]);
  await add('three', 'inspect', [call('b', 'Get-Content foo'), done(3)]);
  const latest = await report({ ...options, last: 1 });
  assert.equal(latest.totals.verifications, 0);
  const updated = await record(options, state);
  assert.equal(updated.sample, 3);
  assert.equal(updated.comparison.verification.deltaPerSession.failedCommands, -1);
  assert.equal(updated.comparison.verification.deltaPerSession.checkPasses, 1);
  assert.equal(updated.comparison.inspection, undefined);
  assert.equal(await record(options, state), null);
  assert.doesNotMatch(await readFile(state, 'utf8'), /Get-Content|private-project|node --test foo/);
});
test('worker duration requires paired observations and missing command exits remain unknown', async t => {
  const { add, options } = await fixture(t);
  const at = (row, n) => ({ ...row, timestamp: '2026-11-01T10:00:0' + n + 'Z' });
  await add('one', 'root', [
    item('function_call', { name: 'spawn_agent', call_id: 's' }),
    at(out('s', '{"agent_id":"worker-1"}'), 2),
    item('function_call', { name: 'close_agent', arguments: '{"target":"worker-1"}', call_id: 'c' }),
    at(out('c', '{"status":"completed"}'), 7),
    call('a', 'node --test a'),
    out('a', 'Output:\nProcess exited with code 1'),
    item('function_call', { name: 'wait_agent', call_id: 'w' }),
    out('w', 'done'),
    done(1),
  ]);
  const { totals } = await report(options);
  assert.deepEqual([totals.workerMs, totals.missingLifetimes, totals.missingWaits, totals.missingExits, totals.failedCommands], [5000, 0, 1, 1, 0]);
});

test('desktop worker receipts, opaque wrappers and direct shell invocations', async t => {
  const { add, options } = await fixture(t);
  await add('desktop', 'one', [
    event('task_started'),
    item('function_call', { name: 'spawn_agent', call_id: 'a' }),
    out('a', '{"task_name":"/root/example"}'),
    item('custom_tool_call', { name: 'exec', input: "text((await tools.exec_command({cmd:'gh pr checks 17'})).output)" }),
    item('custom_tool_call', { name: 'exec', input: "text('tools.exec_command()')" }),
    event('task_started'),
    done(1),
  ]);
  const { totals } = await report(options);
  assert.equal(totals.workerLaunches, 1);
  assert.equal(totals.missingLifetimes, 1);
  assert.equal(totals.ciPolls, 1);
  assert.equal(totals.opaqueCalls, 1);
  assert.equal(totals.followUps, 1);
});

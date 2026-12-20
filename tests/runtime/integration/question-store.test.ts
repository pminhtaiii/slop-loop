import assert from 'node:assert/strict';
import { lstat, mkdtemp, realpath, rm, rmdir, mkdir, writeFile, readFile, unlink, link, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createQuestionStore, QuestionStoreError, type QuestionStoreOptions } from '../../../src/persistence/adapters/question-store.ts';

async function fixture(
  run: (options: QuestionStoreOptions, temp: string) => Promise<void>,
  quotas: QuestionStoreOptions['quotas'] = { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 65536 },
): Promise<void> {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'question-store-')));
  try {
    await run({ root: join(temp, 'store'), targetRoots: [], quotas }, temp);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
const invalidRecord = (error: unknown) => error instanceof QuestionStoreError && error.reasonCode === 'invalid-record';

test('question records use monotonic CAS and survive a fresh store instance without repair state', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'question-store-')));
  try {
    const options = { root: join(temp, 'store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 65536 } };
    const first = await createQuestionStore(options);
    assert.equal(await first.load('session-a'), null);
    const payload = { sessionId: 'session-a', budget: { consumed: 123, reserved: 45 }, closed: false };
    assert.deepEqual(await first.compareAndSet('session-a', 0, payload), { ok: true, value: { version: 1, payload } });
    payload.budget.consumed = 0;
    const second = await createQuestionStore(options);
    assert.deepEqual(await second.load('session-a'), { version: 1, payload: { sessionId: 'session-a', budget: { consumed: 123, reserved: 45 }, closed: false } });
    assert.deepEqual(await second.compareAndSet('session-a', 0, {}), { ok: false, reasonCode: 'conflict' });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('competing store instances permit one CAS winner and stable bounded listing', async () =>
  fixture(async options => {
    const first = await createQuestionStore(options);
    assert.ok((await first.compareAndSet('session-a', 0, { consumed: 1 })).ok);
    const second = await createQuestionStore(options);
    const outcomes = await Promise.all([first.compareAndSet('session-a', 1, { consumed: 2 }), second.compareAndSet('session-a', 1, { consumed: 3 })]);
    assert.equal(outcomes.filter(row => row.ok).length, 1);
    assert.deepEqual(
      outcomes.find(row => !row.ok),
      { ok: false, reasonCode: 'conflict' },
    );
    assert.equal((await first.load('session-a'))?.version, 2);
    assert.ok((await first.compareAndSet('session-b', 0, { consumed: 4 })).ok);
    const page = await first.list({ limit: 1 });
    assert.deepEqual(page, { records: [{ id: 'session-a', version: 2 }], nextCursor: 'session-a' });
    assert.ok(page.nextCursor);
    assert.deepEqual(await second.list({ limit: 1, cursor: page.nextCursor }), { records: [{ id: 'session-b', version: 1 }], nextCursor: null });
    await assert.rejects(first.list({ limit: 1, cursor: 'unknown' }), invalidRecord);
  }));

test('record-count and byte quotas refuse before altering the existing session', async () =>
  fixture(
    async options => {
      const store = await createQuestionStore(options);
      assert.ok((await store.compareAndSet('one', 0, { consumed: 14 })).ok);
      assert.deepEqual(await store.compareAndSet('two', 0, {}), { ok: false, reasonCode: 'quota-exhausted' });
      assert.deepEqual(await store.compareAndSet('one', 1, { text: 'x'.repeat(2048) }), { ok: false, reasonCode: 'quota-exhausted' });
      assert.deepEqual(await store.load('one'), { version: 1, payload: { consumed: 14 } });
      assert.deepEqual(await store.list({ limit: 10 }), { records: [{ id: 'one', version: 1 }], nextCursor: null });
    },
    { maxRecords: 1, maxRecordBytes: 1024, maxTotalBytes: 8192 },
  ));

test('total storage quota accounts for atomic staging and preserves the prior record', async () =>
  fixture(
    async options => {
      const store = await createQuestionStore(options);
      assert.ok((await store.compareAndSet('one', 0, { text: 'x'.repeat(100) })).ok);
      const before = await store.load('one');
      assert.deepEqual(await store.compareAndSet('one', 1, { text: 'x'.repeat(1800) }), { ok: false, reasonCode: 'quota-exhausted' });
      assert.deepEqual(await store.load('one'), before);
    },
    { maxRecords: 10, maxRecordBytes: 4096, maxTotalBytes: 1200 },
  ));

test('corrupt checksum and truncated JSON never become an absent or fresh record', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('session-a', 0, { consumed: 14 })).ok);
    const path = join(options.root, 'records', 'session-a.json');
    const original = await readFile(path, 'utf8');
    const corrupt = JSON.parse(original) as Record<string, unknown>;
    corrupt['payload'] = { consumed: 0 };
    await writeFile(path, JSON.stringify(corrupt));
    await assert.rejects(store.load('session-a'), invalidRecord);
    assert.deepEqual(await store.compareAndSet('session-a', 0, {}), { ok: false, reasonCode: 'invalid-record' });
    await writeFile(path, original.slice(0, 16));
    await assert.rejects(store.load('session-a'), invalidRecord);
  }));

test('an intact empty catalog survives cleanup of empty directories', async () =>
  fixture(async options => {
    await createQuestionStore(options);
    const catalog = join(options.root, 'catalog.json');
    const before = await readFile(catalog);
    for (const dirs of [['records', 'locks'], ['locks'], ['records']]) {
      for (const dir of dirs) await rmdir(join(options.root, dir));
      const store = await createQuestionStore(options);
      assert.deepEqual(await store.list({ limit: 1 }), { records: [], nextCursor: null });
      assert.deepEqual(await readFile(catalog), before);
    }
    const store = await createQuestionStore(options);
    assert.equal((await store.compareAndSet('one', 0, {})).ok, true);
    await unlink(join(options.root, 'records', 'one.json'));
    await rmdir(join(options.root, 'records'));
    await assert.rejects(createQuestionStore(options), QuestionStoreError);
    await assert.rejects(lstat(join(options.root, 'records')), { code: 'ENOENT' });
  }));

test('a corrupt empty catalog cannot restore directories', async () =>
  fixture(async options => {
    await createQuestionStore(options);
    await rmdir(join(options.root, 'locks'));
    await writeFile(join(options.root, 'catalog.json'), JSON.stringify({ schemaVersion: 'question-session-catalog/1', ids: [], checksum: 'invalid' }));
    await assert.rejects(createQuestionStore(options), invalidRecord);
    await assert.rejects(lstat(join(options.root, 'locks')), { code: 'ENOENT' });
  }));

test('missing known record and missing catalog fail closed across reopening', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('session-a', 0, { reserved: 200 })).ok);
    await unlink(join(options.root, 'records', 'session-a.json'));
    const reopened = await createQuestionStore(options);
    await assert.rejects(reopened.load('session-a'), invalidRecord);
    assert.deepEqual(await reopened.compareAndSet('session-a', 0, { reserved: 0 }), { ok: false, reasonCode: 'invalid-record' });
    await unlink(join(options.root, 'catalog.json'));
    await assert.rejects(createQuestionStore(options), invalidRecord);
  }));

test('host payload validation is enforced on writes and existing records without invoking getters', async () =>
  fixture(async options => {
    const store = await createQuestionStore({ ...options, validatePayload: value => typeof value === 'object' && value !== null && 'consumed' in value });
    let getterCalls = 0;
    const borrowed = Object.defineProperty({}, 'consumed', {
      enumerable: true,
      get() {
        getterCalls++;
        return 1;
      },
    });
    assert.deepEqual(await store.compareAndSet('one', 0, borrowed), { ok: false, reasonCode: 'invalid-record' });
    assert.equal(getterCalls, 0);
    assert.deepEqual(await store.compareAndSet('one', 0, { wrong: 1 }), { ok: false, reasonCode: 'invalid-record' });
    assert.ok((await store.compareAndSet('one', 0, { consumed: 10 })).ok);
    const stricter = await createQuestionStore({ ...options, validatePayload: () => false });
    await assert.rejects(stricter.load('one'), invalidRecord);
    const payload = JSON.parse('{"consumed":10,"__proto__":{"polluted":true}}') as unknown;
    assert.ok((await store.compareAndSet('two', 0, payload)).ok);
    assert.equal(Object.hasOwn(Object.prototype, 'polluted'), false);
  }));

test('target-root containment and noncanonical paths refuse storage initialization', async () =>
  fixture(async (options, temp) => {
    await mkdir(join(temp, 'target'));
    await assert.rejects(createQuestionStore({ ...options, root: join(temp, 'target', 'state'), targetRoots: [join(temp, 'target')] }));
    await assert.rejects(createQuestionStore({ ...options, targetRoots: [temp] }));
    await assert.rejects(createQuestionStore({ ...options, root: join(temp, 'store') + '/..' }));
    await mkdir(options.root);
    await writeFile(join(options.root, 'unrecognized'), 'existing data');
    await assert.rejects(createQuestionStore(options));
  }));

test('hardlinked records are rejected without modifying their other link', async () =>
  fixture(async (options, temp) => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('one', 0, { consumed: 5 })).ok);
    const path = join(options.root, 'records', 'one.json');
    const linked = join(temp, 'linked.json');
    await link(path, linked);
    const before = await readFile(linked, 'utf8');
    await assert.rejects(store.load('one'), invalidRecord);
    assert.deepEqual(await store.compareAndSet('one', 1, { consumed: 0 }), { ok: false, reasonCode: 'invalid-record' });
    assert.equal(await readFile(linked, 'utf8'), before);
  }));

test('linked directory components refuse admission and do not write through the link', async () =>
  fixture(async (options, temp) => {
    const outside = join(temp, 'outside');
    await mkdir(outside);
    const linked = join(temp, 'linked');
    await symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(createQuestionStore({ ...options, root: join(linked, 'store') }));
    await assert.rejects(lstat(join(outside, 'store', 'catalog.json')), { code: 'ENOENT' });
  }));

test('a distinct process restores and updates the same consumed and reserved session state', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('one', 0, { consumed: 123, reserved: 45 })).ok);
    const suffix = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
    const moduleUrl = new URL('../../../src/persistence/adapters/question-store' + suffix, import.meta.url).href;
    const script =
      "const {createQuestionStore}=await import(process.argv[1]);const store=await createQuestionStore(JSON.parse(process.argv[2]));const record=await store.load('one');console.log(JSON.stringify({pid:process.pid,record,write:await store.compareAndSet('one',record.version,{consumed:150,reserved:45})}));";
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, moduleUrl, JSON.stringify(options)], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    assert.equal(child.status, 0, child.stderr);
    const observed = JSON.parse(child.stdout) as { pid: number; record: unknown; write: unknown };
    assert.notEqual(observed.pid, process.pid);
    assert.deepEqual(observed.record, { version: 1, payload: { consumed: 123, reserved: 45 } });
    assert.deepEqual(observed.write, { ok: true, value: { version: 2, payload: { consumed: 150, reserved: 45 } } });
    assert.deepEqual(await store.load('one'), { version: 2, payload: { consumed: 150, reserved: 45 } });
  }));

test('separate processes cannot both commit the same expected session version', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('one', 0, { consumed: 1 })).ok);
    const suffix = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
    const moduleUrl = new URL('../../../src/persistence/adapters/question-store' + suffix, import.meta.url).href;
    const script =
      "const {createQuestionStore}=await import(process.argv[1]);const store=await createQuestionStore(JSON.parse(process.argv[2]));console.log(JSON.stringify({pid:process.pid,result:await store.compareAndSet('one',1,{consumed:Number(process.argv[3])})}));";
    const run = promisify(execFile);
    const children = await Promise.all(
      [2, 3].map(amount => run(process.execPath, ['--input-type=module', '-e', script, moduleUrl, JSON.stringify(options), String(amount)], { windowsHide: true, timeout: 10000, maxBuffer: 262144 })),
    );
    const observed = children.map(child => JSON.parse(child.stdout) as { pid: number; result: { ok: boolean; reasonCode?: string } });
    assert.notEqual(observed[0]?.pid, observed[1]?.pid);
    assert.ok(observed.every(child => child.pid !== process.pid));
    assert.equal(observed.filter(child => child.result.ok).length, 1);
    assert.deepEqual(observed.find(child => !child.result.ok)?.result, { ok: false, reasonCode: 'conflict' });
    assert.equal((await store.load('one'))?.version, 2);
  }));

test('abandoned atomic-write staging files are recovered while non-regular temp entries and arbitrary entries fail closed', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('one', 0, { consumed: 7 })).ok);
    const rootTmp = join(options.root, '.tmp-11111111-2222-4333-8444-555555555555');
    const recTmp = join(options.root, 'records', '.tmp-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    await writeFile(rootTmp, '{"partial":true');
    await writeFile(recTmp, '{"partial":true');
    assert.deepEqual(await store.load('one'), { version: 1, payload: { consumed: 7 } });
    assert.deepEqual(await store.list({ limit: 10 }), { records: [{ id: 'one', version: 1 }], nextCursor: null });
    assert.ok((await store.compareAndSet('one', 1, { consumed: 9 })).ok);

    const dirTmp = join(options.root, 'records', '.tmp-12345678-1234-4123-8123-123456789abc');
    await mkdir(dirTmp);
    await assert.rejects(store.load('one'), invalidRecord);
  }));

test('compareAndSet storage reservations enforce record and total headroom before dispatch', async () =>
  fixture(
    async options => {
      const store = await createQuestionStore(options);
      assert.deepEqual(await store.compareAndSet('one', 0, { small: true }, { reserveBytes: 3900 }), { ok: false, reasonCode: 'quota-exhausted' });
      assert.equal(await store.load('one'), null);
      assert.ok((await store.compareAndSet('one', 0, { small: true }, { reserveBytes: 1500 })).ok);
      assert.deepEqual(await store.compareAndSet('two', 0, { small: true }, { reserveBytes: 1500 }), { ok: false, reasonCode: 'quota-exhausted' });
      assert.ok((await store.compareAndSet('one', 1, { settled: true }, { reserveBytes: 0 })).ok);
    },
    { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4500 },
  ));

test('a sibling can grow only within the headroom left by an admitted checkpoint and terminal write', async () =>
  fixture(
    async options => {
      const store = await createQuestionStore(options);
      const data = (n: number) => ({ text: 'x'.repeat(n) });
      assert.ok((await store.compareAndSet('one', 0, data(0), { reserveBytes: 1800 })).ok);
      assert.ok((await store.compareAndSet('two', 0, data(0))).ok);
      assert.ok((await store.compareAndSet('two', 1, data(300))).ok);
      assert.deepEqual(await store.compareAndSet('two', 2, data(1500)), { ok: false, reasonCode: 'quota-exhausted' });
      assert.ok((await store.compareAndSet('one', 1, data(1700), { reserveBytes: 1800 })).ok);
      assert.deepEqual(await store.compareAndSet('one', 2, data(1801)), { ok: false, reasonCode: 'quota-exhausted' });
      assert.ok((await store.compareAndSet('one', 2, data(1800))).ok);
    },
    { maxRecords: 5, maxRecordBytes: 3100, maxTotalBytes: 5100 },
  ));

test('overlapping admission must fit alongside the remaining reserve', async () =>
  fixture(
    async options => {
      const store = await createQuestionStore(options);
      const data = (length: number) => ({ text: 'x'.repeat(length) });
      assert.ok((await store.compareAndSet('one', 0, data(0), { reserveBytes: 1000 })).ok);
      assert.ok((await store.compareAndSet('one', 1, data(400), { reserveBytes: 1 })).ok);
      assert.deepEqual(await store.compareAndSet('one', 2, data(500), { reserveBytes: 3000, newAdmission: true }), { ok: false, reasonCode: 'quota-exhausted' });
      assert.ok((await store.compareAndSet('one', 2, data(500), { reserveBytes: 500, newAdmission: true })).ok);
      assert.ok((await store.compareAndSet('one', 3, data(1600))).ok);
    },
    { maxRecords: 2, maxRecordBytes: 3000, maxTotalBytes: 10000 },
  ));

test('a staged catalog commits only when its exact terminal record has reached disk', async () =>
  fixture(async options => {
    const store = await createQuestionStore(options);
    assert.ok((await store.compareAndSet('one', 0, { running: true }, { reserveBytes: 500 })).ok);
    const path = join(options.root, 'records', 'one.json');
    const catalogPath = join(options.root, 'catalog.json');
    const before = await readFile(path, 'utf8');
    const held = await readFile(catalogPath, 'utf8');
    assert.ok((await store.compareAndSet('one', 1, { complete: true })).ok);
    const terminal = await readFile(path, 'utf8');
    const released = await readFile(catalogPath, 'utf8');
    const staged = join(options.root, '.catalog-one.' + createHash('sha256').update(JSON.stringify(terminal)).digest('hex'));
    for (const committed of [false, true]) {
      await writeFile(path, committed ? terminal : before);
      await writeFile(catalogPath, held);
      await writeFile(staged, released);
      const reopened = await createQuestionStore(options);
      assert.equal((await reopened.load('one'))?.version, committed ? 2 : 1);
      assert.equal(await readFile(catalogPath, 'utf8'), committed ? released : held);
      await assert.rejects(readFile(staged), { code: 'ENOENT' });
    }
  }));

test('question store initialization rejects over-quota initial catalog before creating root directory and keeps empty-dir invariant', async () =>
  fixture(async (_options, dir) => {
    const missingRoot = join(dir, 'fresh-root');
    const options: QuestionStoreOptions = {
      root: missingRoot,
      targetRoots: [],
      quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 100 },
    };
    await assert.rejects(createQuestionStore(options), err => err instanceof QuestionStoreError && err.reasonCode === 'quota-exhausted');
    await assert.rejects(lstat(missingRoot), { code: 'ENOENT' });

    const created = await createQuestionStore({
      root: missingRoot,
      targetRoots: [],
      quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4096 },
    });
    assert.equal(await created.load('missing'), null);

    const existingEmptyDir = join(dir, 'existing-empty');
    await mkdir(existingEmptyDir, { recursive: true });
    await assert.rejects(
      createQuestionStore({
        root: existingEmptyDir,
        targetRoots: [],
        quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4096 },
      }),
      err => err instanceof QuestionStoreError && err.reasonCode === 'store-unavailable',
    );
    await mkdir(join(existingEmptyDir, 'records'));
    await mkdir(join(existingEmptyDir, 'locks'));
    await assert.rejects(
      createQuestionStore({
        root: existingEmptyDir,
        targetRoots: [],
        quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4096 },
      }),
      invalidRecord,
    );

    const nestedRoot = join(dir, 'nested', 'deep', 'store');
    const nested = await createQuestionStore({
      root: nestedRoot,
      targetRoots: [],
      quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4096 },
    });
    assert.equal(await nested.load('missing'), null);
    await mkdir(join(dir, 'nested', 'deep', '.init-interrupted-leftover'), { recursive: true });
    const reopenedNested = await createQuestionStore({ root: nestedRoot, targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 4096, maxTotalBytes: 4096 } });
    assert.equal(await reopenedNested.load('missing'), null);

    // I-07: Held record shrinking (remaining 1 digit -> 4 digits) succeeds under tight maxTotalBytes.
    const tightStore = await createQuestionStore({
      root: join(dir, 'tight-i07'),
      targetRoots: [],
      quotas: { maxRecords: 4, maxRecordBytes: 4096, maxTotalBytes: 4500 },
    });
    assert.ok((await tightStore.compareAndSet('a', 0, { pad: 'x'.repeat(20) }, { reserveBytes: 1500, newAdmission: true })).ok);
    const smallLoad = await tightStore.load('a');
    assert.ok(smallLoad);
    // Write near ceiling (leaving 1-digit remaining) then write sibling near budget limit, then shrink 'a' to expand digits.
    const nearPeak = await tightStore.compareAndSet('a', 1, { pad: 'x'.repeat(1515) }, { reserveBytes: 1 });
    assert.ok(nearPeak.ok);
    let siblingVersion = 0;
    for (const size of [600, 400, 200, 50, 10]) {
      const wr = await tightStore.compareAndSet('b', siblingVersion, { p: 'y'.repeat(size) });
      if (wr.ok) {
        siblingVersion = wr.value.version;
        break;
      }
    }
    const shrunk = await tightStore.compareAndSet('a', 2, { pad: '' }, { reserveBytes: 1 });
    assert.equal(shrunk.ok, true, JSON.stringify(shrunk));
  }));

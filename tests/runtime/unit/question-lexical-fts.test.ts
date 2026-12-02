import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import test from 'node:test';
import type { SourceSnapshotV1, SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../../src/foundation/question-repository-primitives.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createQuestionIndex } from '../../../src/questions/index.ts';
import { extractLexicalQueryTokens, extractSafeLexicalTokens, scrubSensitiveValues } from '../../../src/questions/lexical.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const baseProfile = QUESTION_FIXTURE_PROFILES.find(item => item.profileId === 'medium');
assert.ok(baseProfile);
const profile = {
  ...baseProfile.profile,
  retrieval: { ...baseProfile.profile.retrieval, maxFiles: 50, maxChunks: 200, maxExactScanVectors: 200, maxVectorDimensions: 2 },
};
const limits = profile.retrieval;

test('extractSafeLexicalTokens scrubs credentials, sensitive assignments, and high-entropy secrets while retaining safe identifiers', () => {
  const fakeOpenAiKey = 'sk-' + 'projAbCdEfGhIjKlMnOpQrStUvWxYz1234';
  const fakeGhToken = 'ghp_' + '1234567890abcdefghijklmnopqrstuvwxyz1234';
  // Protected-pattern chunks return empty lexical bag
  assert.equal(extractSafeLexicalTokens(`openai = "${fakeOpenAiKey}"\ngh = "${fakeGhToken}"`), '');
  assert.equal(extractSafeLexicalTokens('password = "UltraSecretValue99"\ndef ok(): pass'), '');
  assert.equal(extractSafeLexicalTokens('MARKER_SECRET_VALUE_1234 def ok(): pass'), '');

  // Non-protected chunks with opaque/URL/JWT/unquoted credentials still scrub sensitive values while retaining safe code terms
  const fakeAwsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'].join('.');
  const fakeBearer = 'Bearer ' + 'tok_1234567890_secret';
  const fakeBasic = 'Basic ' + 'YWRtaW46c2VjcmV0MQ==';
  const fakePem = ['-----BEGIN', ' PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQE=\n-----END', ' PRIVATE KEY-----'].join('');
  const mixedSource = [
    'url = "postgres://dbuser:TopSecretPass42@internal.example.com/prod"',
    'passwd: s3cr3tVal99',
    `aws = "${fakeAwsKey}"`,
    `jwt = "${fakeJwt}"`,
    `basic_hdr = "${fakeBasic}"`,
    'opaque = "aB9kL2pQ7xR4mN8vZ1wC5tY"',
    'API_KEY = os.getenv("FLIGHT_API_KEY")',
    'def load_config_timeout(): return 30',
  ].join('\n');

  const safe = extractSafeLexicalTokens(mixedSource, ['config.py']);
  for (const leaked of ['s3cr3tval99', 'topsecretpass42', 'dbuser', 'akiaiosfodnn7example', 'dozjgnryp4j3j', 'ywrta', 'ab9kl2pq7xr4mn8vz1wc5ty']) {
    assert.equal(safe.includes(leaked), false, `unexpected secret token leaked: ${leaked}`);
  }
  assert.ok(safe.includes('load'));
  assert.ok(safe.includes('config'));
  assert.ok(safe.includes('timeout'));
  assert.ok(safe.includes('getenv'));
  assert.ok(extractLexicalQueryTokens('What does load_config_timeout return?').includes('timeout'));

  // Bearer/PEM protected blocks return empty lexical bag and scrub cleanly in scrubSensitiveValues
  assert.equal(extractSafeLexicalTokens(`hdr = "${fakeBearer}"`), '');
  assert.equal(extractSafeLexicalTokens(`key = """\n${fakePem}\n"""`), '');
  assert.equal(scrubSensitiveValues(`prefix ${fakeBearer} ${fakeBasic} ${fakePem} suffix`).trim().replace(/\s+/gu, ' '), 'prefix suffix');

  // Plain documentation prose following "Basic" or "Bearer" is not scrubbed by AUTH_SCHEME_RE
  assert.equal(scrubSensitiveValues('Basic setup'), 'Basic setup');
  assert.deepEqual(extractLexicalQueryTokens('Basic setup'), ['basic', 'setup']);
  assert.deepEqual(extractLexicalQueryTokens('Basic configuration flow'), ['basic', 'configuration', 'flow']);
  assert.equal(scrubSensitiveValues('Basic configuration and Bearer token flow'), 'Basic configuration and Bearer token flow');

  // Metadata extras precede body text so path, symbol, and heading survive long bodies (> 256 tokens)
  const longBody = Array.from({ length: 300 }, (_, i) => `uniquebodyword${i}`).join(' ');
  const combined = extractSafeLexicalTokens(longBody, ['src/gateway/router.py', 'Gateway.route_request', '# Routing']);
  for (const expected of ['gateway', 'router', 'route', 'request', 'routing']) {
    assert.ok(combined.split(' ').includes(expected), `expected priority extra token ${expected} to survive cap`);
  }
});

test('lexical tokens retain auth prose where separators are the only credential signal', () => {
  assert.deepEqual(extractLexicalQueryTokens('Basic client/server'), ['basic', 'client', 'server']);
  assert.deepEqual(extractLexicalQueryTokens('Basic architectureoverview/setup'), ['basic', 'architectureoverview', 'setup']);
  assert.deepEqual(extractLexicalQueryTokens('Basic fixture12345 setup'), ['setup']);
  const unpaddedBasic = Buffer.from('k:' + 'j'.repeat(13)).toString('base64');
  assert.deepEqual(extractLexicalQueryTokens('Basic ' + unpaddedBasic + ' setup'), ['setup']);
  assert.equal(scrubSensitiveValues('bearer token-based'), 'bearer token-based');

  // Protection is checked per source field before the fields are joined for tokenization.
  assert.equal(extractSafeLexicalTokens('token-based', ['bearer']), 'bearer token based');
  assert.deepEqual(extractLexicalQueryTokens('bearer token-based'), []);
});

test('lexical tokens omit complete modular crypt hashes and retain surrounding words', () => {
  const bcryptPayload = 'saltsalt'.repeat(6) + 'check';
  const hashes = [
    '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$bG9uZ2VyZml4dHVyZWRpZ2VzdA',
    '$argon2i$m=4096,t=3,p=1$c29tZXNhbHQ$bG9uZ2VyZml4dHVyZWRpZ2VzdA',
    ...['2a', '2b', '2y'].map(id => `$${id}$12$${bcryptPayload}`),
    '$6$rounds=5000$fixture_salt$' + 'hash'.repeat(21) + 'ok',
    '$sha1$48000$fixturesalt$' + 'hash'.repeat(7),
  ];
  for (const hash of hashes) {
    const text = `before ${hash}. after`;
    assert.deepEqual(extractLexicalQueryTokens(text), ['before', 'after']);
    assert.equal(extractSafeLexicalTokens(text), 'before after');
  }
});

test('SQLite index stores tokens in contentless FTS5 (no raw source text), cleans up on refresh/revoke, and survives reopen with 0 writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lexical-fts-'));
  const target = join(dir, 'target');
  await mkdir(target);
  const dbPath = join(dir, 'index.sqlite');
  try {
    const embedding = createControlledQuestionEmbedding(
      { id: 'lex/1', dimension: 2, maxTokens: 512 },
      text => Array.from({ length: Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12)) }, () => 1),
      () => [1, 0],
    );
    const embeddingDigest = computeFileDigest(embedding.profile.id);
    const makeStore = (filesMap: ReadonlyMap<string, string>) => {
      const binding = {
        repositoryId: 'repo-lex',
        workspaceId: 'ws-lex',
        revisionDigest: computeFileDigest(JSON.stringify([...filesMap.entries()])),
        policyDigest: computeFileDigest('policy'),
      };
      const manifest = [...filesMap.entries()].map(([path, content]) => ({ path, originalByteDigest: computeFileDigest(content) })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const manifestDigest = computeSourceManifestDigest(manifest);
      const snapshot: SourceSnapshotV1 = {
        snapshotId: 'snap-' + filesMap.size,
        binding,
        manifest,
        manifestDigest,
        acquisitionId: 'acq-lex',
        admissionLimits: { maxFiles: 50, maxBytes: 200_000, maxElapsedMs: 60_000 },
      };
      const sources = manifest.map(file => {
        const content = filesMap.get(file.path) ?? '';
        const lines = content.split('\n');
        return {
          file: { ...file, fileType: 'python-source' as const, lineCount: lines.length },
          binding,
          snapshotId: snapshot.snapshotId,
          manifestDigest,
          maxSourceBytes: 10_000,
          maxChunks: 100,
          pageLines: 60,
          repository: {
            async checkBinding() {
              return { status: 'ok' as const, binding };
            },
            async readSpan({ path, startLine, endLine }: { path: string; startLine: number; endLine: number }): Promise<SpanResultV1> {
              const targetLines = (filesMap.get(path) ?? '').split('\n');
              if (startLine > targetLines.length) return { status: 'invalid', reasonCode: 'out-of-range' };
              const excerpt = targetLines.slice(startLine - 1, endLine).join('\n');
              return {
                status: 'ok',
                span: {
                  path,
                  range: { startLine, endLine },
                  excerpt,
                  evidenceId: 'ev',
                  snapshotId: snapshot.snapshotId,
                  manifestDigest,
                  originalByteDigest: computeFileDigest(filesMap.get(path) ?? ''),
                  excerptDigest: computeFileDigest(excerpt),
                  truncation: { kind: 'none' },
                  identity: { binding, taskId: 't', sessionId: 's', runId: 'r', questionId: 'q', configDigest: computeFileDigest('cfg') },
                },
              };
            },
          },
        };
      });
      return { snapshot, sources, configDigest: computeFileDigest('cfg') };
    };

    const ledger = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
    assert.ok(ledger.ok);

    const v1 = makeStore(
      new Map([
        ['a_lease.py', 'def acquire_lease():\n    return "409 LeaseConflict fencing_epoch"'],
        ['b_secret.py', 'def secret_holder():\n    password = "SuperSecretValue123"\n    return "safe_beacon"'],
      ]),
    );
    const index1 = createQuestionIndex({
      databasePath: dbPath,
      targetRoots: [target],
      limits,
      configDigest: v1.configDigest,
      embeddingDigest,
      embedding,
      budget: ledger.value,
      authorize: async () => true,
    });
    let index2: ReturnType<typeof createQuestionIndex> | undefined;
    try {
      const sync1 = await index1.synchronize({ snapshot: v1.snapshot, sources: v1.sources, expectedGenerationId: null }, control());
      assert.equal(sync1.status, 'ok');
      if (sync1.status !== 'ok') return;

      assert.ok(index1.searchLexical);
      const lexHit = await index1.searchLexical({ snapshot: v1.snapshot, generationId: sync1.generation.generationId, queryTokens: ['leaseconflict', 'fencing'], limit: 10 }, control());
      assert.equal(lexHit.status, 'ok');
      if (lexHit.status === 'ok') assert.equal(lexHit.matches.length, 1);

      // Ensure scrubbed secret literal NEVER matches in FTS5
      const lexSecret = await index1.searchLexical({ snapshot: v1.snapshot, generationId: sync1.generation.generationId, queryTokens: ['supersecretvalue123'], limit: 10 }, control());
      assert.equal(lexSecret.status, 'ok');
      if (lexSecret.status === 'ok') assert.equal(lexSecret.matches.length, 0);

      // Incremental refresh replacing a_lease.py -> removes old token, indexes new token
      const v2 = makeStore(new Map([['a_lease.py', 'def acquire_lease():\n    return "200 quorum_granted_ok"']]));
      const sync2 = await index1.synchronize({ snapshot: v2.snapshot, sources: v2.sources, expectedGenerationId: sync1.generation.generationId }, control());
      assert.equal(sync2.status, 'ok');
      if (sync2.status !== 'ok') return;
      const staleTerm = await index1.searchLexical({ snapshot: v2.snapshot, generationId: sync2.generation.generationId, queryTokens: ['leaseconflict'], limit: 10 }, control());
      assert.equal(staleTerm.status, 'ok');
      if (staleTerm.status === 'ok') assert.equal(staleTerm.matches.length, 0);
      await index1.close();

      // Verify SQLite FTS5 table is strictly contentless (tokens === null) and staged_lexical is empty
      const rawDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const storedFts = rawDb.prepare('SELECT rowid, tokens FROM chunks_fts').all() as { rowid: number; tokens: string | null }[];
        assert.ok(storedFts.length >= 1);
        assert.ok(storedFts.every(row => row.tokens === null));
        const stagedCount = rawDb.prepare('SELECT count(*) AS c FROM staged_lexical').get() as { c: number };
        assert.equal(stagedCount.c, 0);
      } finally {
        rawDb.close();
      }

      // Physical reopen preserves 0 vectorWrites and serves lexical search
      index2 = createQuestionIndex({
        databasePath: dbPath,
        targetRoots: [target],
        limits,
        configDigest: v2.configDigest,
        embeddingDigest,
        embedding,
        budget: ledger.value,
        authorize: async () => true,
      });
      const reopen = await index2.synchronize({ snapshot: v2.snapshot, sources: v2.sources, expectedGenerationId: sync2.generation.generationId }, control());
      assert.equal(reopen.status, 'ok');
      if (reopen.status === 'ok') {
        assert.equal(reopen.vectorWrites, 0);
        assert.ok(index2.searchLexical);
        const hitAfterReopen = await index2.searchLexical({ snapshot: v2.snapshot, generationId: reopen.generation.generationId, queryTokens: ['quorum'], limit: 10 }, control());
        assert.equal(hitAfterReopen.status, 'ok');
        if (hitAfterReopen.status === 'ok') assert.equal(hitAfterReopen.matches.length, 1);
      }
      await index2.revoke();
      const postRevokeDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assert.equal((postRevokeDb.prepare('SELECT count(*) AS c FROM staged_lexical').get() as { c: number }).c, 0);
        assert.equal((postRevokeDb.prepare('SELECT count(*) AS c FROM chunk_fts_ids').get() as { c: number }).c, 0);
      } finally {
        postRevokeDb.close();
      }
    } finally {
      await index1.close();
      await index2?.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('pre-FTS5 legacy SQLite generation recovers via synchronize backfill while tampered digests stay unavailable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lexical-legacy-'));
  const target = join(dir, 'target');
  await mkdir(target);
  const dbPath = join(dir, 'legacy.sqlite');
  try {
    const embedding = createControlledQuestionEmbedding(
      { id: 'lex-legacy/1', dimension: 2, maxTokens: 512 },
      text => Array.from({ length: Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12)) }, () => 1),
      () => [1, 0],
    );
    const embeddingDigest = computeFileDigest(embedding.profile.id);
    const filesMap = new Map([['legacy_mod.py', 'def legacy_quorum_check():\n    return "quorum_ready"']]);
    const binding = {
      repositoryId: 'repo-legacy',
      workspaceId: 'ws-legacy',
      revisionDigest: computeFileDigest('rev-legacy'),
      policyDigest: computeFileDigest('policy'),
    };
    const manifest = [{ path: 'legacy_mod.py', originalByteDigest: computeFileDigest(filesMap.get('legacy_mod.py') ?? '') }];
    const manifestDigest = computeSourceManifestDigest(manifest);
    const snapshot: SourceSnapshotV1 = {
      snapshotId: 'snap-legacy',
      binding,
      manifest,
      manifestDigest,
      acquisitionId: 'acq-legacy',
      admissionLimits: { maxFiles: 50, maxBytes: 200_000, maxElapsedMs: 60_000 },
    };
    const configDigest = computeFileDigest('cfg');
    const manifestEntry = manifest[0];
    assert.ok(manifestEntry);
    const sources = [
      {
        file: { ...manifestEntry, fileType: 'python-source' as const, lineCount: 2 },
        binding,
        snapshotId: snapshot.snapshotId,
        manifestDigest,
        maxSourceBytes: 10_000,
        maxChunks: 100,
        pageLines: 60,
        repository: {
          async checkBinding() {
            return { status: 'ok' as const, binding };
          },
          async readSpan({ path, startLine, endLine }: { path: string; startLine: number; endLine: number }): Promise<SpanResultV1> {
            const targetLines = (filesMap.get(path) ?? '').split('\n');
            if (startLine > targetLines.length) return { status: 'invalid', reasonCode: 'out-of-range' };
            const clampedEnd = Math.min(targetLines.length, endLine);
            const excerpt = targetLines.slice(startLine - 1, clampedEnd).join('\n');
            return {
              status: 'ok',
              span: {
                path,
                range: { startLine, endLine: clampedEnd },
                excerpt,
                evidenceId: 'ev',
                snapshotId: snapshot.snapshotId,
                manifestDigest,
                originalByteDigest: manifestEntry.originalByteDigest,
                excerptDigest: computeFileDigest(excerpt),
                truncation: { kind: 'none' },
                identity: { binding, taskId: 't', sessionId: 's', runId: 'r', questionId: 'q', configDigest },
              },
            };
          },
        },
      },
    ];

    const ledger = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
    assert.ok(ledger.ok);
    const makeIdx = () =>
      createQuestionIndex({
        databasePath: dbPath,
        targetRoots: [target],
        limits,
        configDigest,
        embeddingDigest,
        embedding,
        budget: ledger.value,
        authorize: async () => true,
      });

    const idx1 = makeIdx();
    let oldGenId = '';
    try {
      const s1 = await idx1.synchronize({ snapshot, sources, expectedGenerationId: null }, control());
      assert.equal(s1.status, 'ok');
      if (s1.status !== 'ok') return;
      oldGenId = s1.generation.generationId;
    } finally {
      await idx1.close();
    }

    // Mutate DB to match exact pre-FTS5 integrity digest (empty chunk_fts_ids + chunks_fts)
    const raw = new DatabaseSync(dbPath);
    try {
      raw.exec('DELETE FROM chunks_fts; DELETE FROM chunk_fts_ids;');
      const h = createHash('sha256');
      for (const query of ['SELECT id,data FROM head ORDER BY id', 'SELECT path,data FROM files ORDER BY path', 'SELECT id,path,data FROM chunks ORDER BY id']) {
        h.update(query);
        for (const row of raw.prepare(query).iterate()) h.update(JSON.stringify(row)).update('\n');
      }
      const pub = raw.prepare('SELECT data FROM publication WHERE id=1').get() as { data?: string } | undefined;
      if (pub?.data) h.update('publication').update(String(pub.data));
      raw.prepare('INSERT OR REPLACE INTO integrity VALUES(1,?)').run(h.digest('hex'));
    } finally {
      raw.close();
    }

    const idx2 = makeIdx();
    try {
      // Legacy DB upgrades seamlessly via synchronize backfill without getting stuck in store-unavailable
      const s2 = await idx2.synchronize({ snapshot, sources, expectedGenerationId: oldGenId }, control());
      assert.equal(s2.status, 'ok');
      if (s2.status !== 'ok') return;
      assert.ok(s2.vectorWrites > 0);
      assert.ok(idx2.searchLexical);
      const lex = await idx2.searchLexical({ snapshot, generationId: s2.generation.generationId, queryTokens: ['quorum', 'ready'], limit: 10 }, control());
      assert.equal(lex.status, 'ok');
      if (lex.status === 'ok') assert.equal(lex.matches.length, 1);
      const rd = await idx2.read({ snapshot, generationId: s2.generation.generationId, maxChunks: 50 }, control());
      assert.equal(rd.status, 'ok');
    } finally {
      await idx2.close();
    }

    // Tampered digest still fails closed with store-unavailable
    const tamper = new DatabaseSync(dbPath);
    let latestGenId = '';
    try {
      const headRow = tamper.prepare('SELECT data FROM head WHERE id=1').get() as { data: string };
      latestGenId = (JSON.parse(headRow.data) as { generationId: string }).generationId;
      tamper.prepare('INSERT OR REPLACE INTO integrity VALUES(1,?)').run('0'.repeat(64));
    } finally {
      tamper.close();
    }
    const idx3 = makeIdx();
    try {
      const badSync = await idx3.synchronize({ snapshot, sources, expectedGenerationId: latestGenId }, control());
      assert.deepEqual(badSync, { status: 'unavailable', reasonCode: 'store-unavailable' });
    } finally {
      await idx3.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

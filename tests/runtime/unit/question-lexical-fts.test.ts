import assert from 'node:assert/strict';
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
import { extractLexicalQueryTokens, extractSafeLexicalTokens } from '../../../src/questions/lexical.ts';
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
  const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
  const mixedSource = [
    'url = "postgres://dbuser:TopSecretPass42@internal.example.com/prod"',
    'passwd: s3cr3tVal99',
    `aws = "${fakeAwsKey}"`,
    `jwt = "${fakeJwt}"`,
    'opaque = "aB9kL2pQ7xR4mN8vZ1wC5tY"',
    'API_KEY = os.getenv("FLIGHT_API_KEY")',
    'def load_config_timeout(): return 30',
  ].join('\n');

  const safe = extractSafeLexicalTokens(mixedSource, ['config.py']);
  for (const leaked of ['s3cr3tval99', 'topsecretpass42', 'dbuser', 'akiaiosfodnn7example', 'dozjgnryp4j3j', 'ab9kl2pq7xr4mn8vz1wc5ty']) {
    assert.equal(safe.includes(leaked), false, `unexpected secret token leaked: ${leaked}`);
  }
  assert.ok(safe.includes('load'));
  assert.ok(safe.includes('config'));
  assert.ok(safe.includes('timeout'));
  assert.ok(safe.includes('getenv'));
  assert.ok(extractLexicalQueryTokens('What does load_config_timeout return?').includes('timeout'));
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
    } finally {
      await index1.close();
      await index2?.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { buildQuestionChunks } from '../../../src/questions/chunks.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { createRetrievalExtensionSyntheticCorpus } from '../../../eval/questions/recall-extension-corpus.ts';
import { createRetrievalExtensionInventory, evaluateRetrievalExtensionSuite, EXTENSION_V2_1_INVENTORY_ID } from '../../../eval/questions/recall-extension-cases.ts';
import { loadFlightAgentCorpusFixture } from '../../../eval/questions/recall-v2-real-repo.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from '../../../eval/questions/recall-cases.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const embeddingSpec = { id: 'ext-test/1', digest: computeFileDigest('ext-test/1'), dimension: 2, maxTokens: 512 } as const;
const countTokens = ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12));

function buildFixtureFlightAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'flight-agent-ext-'));
  mkdirSync(join(dir, 'flight_agent'), { recursive: true });
  mkdirSync(join(dir, 'evaluation'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  writeFileSync(join(dir, 'tests', 'test_models.py'), 'def test_ok():\n    assert True\n', 'utf8');
  writeFileSync(
    join(dir, 'README.md'),
    Array.from({ length: 195 }, (_, i) => {
      if (i === 28) return '## 2. KIẾN TRÚC HỆ THỐNG:';
      if (i === 142) return '## 7. CẤU HÌNH MÔI TRƯỜNG:';
      if (i === 182) return '## 9. FAILURE MODES & SAFEGUARDS:';
      return `line ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'main.py'),
    Array.from({ length: 75 }, (_, i) => {
      if (i === 23) return 'def create_harness():';
      if (i >= 24 && i <= 40) return '    return {"origin": "SGN", "destination": "DAD", "date": "2026-10-07", "max_price": 2000000}';
      if (i === 43) return 'def create_agent():';
      if (i >= 44 && i <= 66) return '    return None';
      return `# m ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'config.py'),
    Array.from({ length: 44 }, (_, i) => {
      if (i === 18) return 'def load_config():';
      if (i >= 19 && i <= 41) return '    return {}';
      return `# c ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'hybrid_agent.py'),
    Array.from({ length: 140 }, (_, i) => {
      if (i === 55) return 'class HybridFlightAgent:';
      if (i === 58) return '    def __init__(self):';
      if (i >= 59 && i <= 74) return '        self.max_replans = 2';
      if (i === 120) return '    def run(self):';
      if (i === 121) return '        return {}';
      return `    # h ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'evaluation', 'scenarios.py'),
    Array.from({ length: 76 }, (_, i) => {
      if (i === 34) return 'SCENARIOS = (';
      if (i >= 35 && i <= 74) return '    "VJ604_VN122",';
      if (i === 75) return ')';
      return `# s ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  writeFileSync(
    join(dir, 'flight_agent', 'failure_modes.py'),
    Array.from({ length: 70 }, (_, i) => {
      if (i === 48) return 'def validate_tool_result():';
      if (i >= 49 && i <= 69) return '    return {"status": "tool_error"}';
      return `# f ${i + 1}`;
    }).join('\n') + '\n',
    'utf8',
  );
  return dir;
}

async function emitChunksForSnapshot(snapshot: RetrievalBenchmarkCorpusSnapshot) {
  const embedding = createControlledQuestionEmbedding(
    embeddingSpec,
    text => Array.from({ length: countTokens({ kind: 'passage', text }) }, () => 1),
    () => [1, 0],
  );
  const binding = { repositoryId: snapshot.repositoryId, workspaceId: 'ws', revisionDigest: snapshot.revisionDigest, policyDigest: computeFileDigest('p') };
  const byPath = new Map<string, readonly { startLine: number; endLine: number }[]>();
  for (const [path, file] of snapshot.files.entries()) {
    const fileLines = file.content.replace(/\r\n/gu, '\n').split('\n');
    if (fileLines.length > 0 && fileLines[fileLines.length - 1] === '') fileLines.pop();
    const built = await buildQuestionChunks(
      {
        file: { path, fileType: file.fileType, originalByteDigest: file.originalByteDigest, lineCount: fileLines.length },
        binding,
        snapshotId: 'snap',
        manifestDigest: snapshot.manifestDigest,
        pageLines: 60,
        maxSourceBytes: 64000,
        maxChunks: 500,
        repository: {
          async checkBinding() {
            return { status: 'ok', binding };
          },
          async readSpan({ startLine, endLine }: { startLine: number; endLine: number }): Promise<SpanResultV1> {
            if (startLine > fileLines.length) return { status: 'invalid', reasonCode: 'out-of-range' };
            const excerpt = fileLines.slice(startLine - 1, endLine).join('\n');
            return {
              status: 'ok',
              span: {
                path,
                range: { startLine, endLine },
                excerpt,
                evidenceId: 'ev',
                snapshotId: 'snap',
                manifestDigest: snapshot.manifestDigest,
                originalByteDigest: file.originalByteDigest,
                excerptDigest: computeFileDigest(excerpt),
                truncation: { kind: 'none' },
                identity: { binding, taskId: 't', sessionId: 's', runId: 'r', questionId: 'q', configDigest: computeFileDigest('c') },
              },
            };
          },
        },
      },
      embedding,
      control(),
    );
    assert.equal(built.file.coverage, 'complete');
    byPath.set(
      path,
      built.chunks.map(c => ({ startLine: c.metadata.startLine, endLine: c.metadata.endLine })),
    );
  }
  return byPath;
}

test('createRetrievalExtensionInventory covers 18 bilingual cases across 3 groups and every gold span fits inside a chunk', async () => {
  const dir = buildFixtureFlightAgentDir();
  try {
    const { synthetic } = createRetrievalExtensionSyntheticCorpus();
    const realPair = loadFlightAgentCorpusFixture(dir);
    const inv = createRetrievalExtensionInventory(realPair, embeddingSpec);

    assert.equal(inv.inventoryId, EXTENSION_V2_1_INVENTORY_ID);
    assert.equal(inv.cases.length, 18);
    assert.equal(inv.cases.filter(c => c.language === 'vi').length, 9);
    assert.equal(inv.cases.filter(c => c.language === 'en').length, 9);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'file-purpose').length, 6);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'markdown-heading-section').length, 6);
    assert.equal(inv.cases.filter(c => c.extensionGroup === 'lexical-bm25').length, 6);

    const synChunks = await emitChunksForSnapshot(synthetic);
    const realChunks = await emitChunksForSnapshot(realPair.v1);
    for (const c of inv.cases) {
      const map = c.extensionTrack === 'synthetic-extension' ? synChunks : realChunks;
      for (const g of c.goldSpans) {
        const ranges = map.get(g.path) ?? [];
        assert.ok(
          ranges.some(r => r.startLine <= g.startLine && r.endLine >= g.endLine),
          `gold span ${c.caseId} ${g.path}:${g.startLine}-${g.endLine} not contained in any emitted chunk`,
        );
      }
    }

    const mediumProfile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'medium');
    assert.ok(mediumProfile);
    assert.equal(typeof evaluateRetrievalExtensionSuite, 'function');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

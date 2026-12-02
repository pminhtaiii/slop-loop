import assert from 'node:assert/strict';
import test from 'node:test';
import type { SpanResultV1 } from '../../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { buildQuestionChunks } from '../../../src/questions/chunks.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { splitMarkdownSections } from '../../../src/questions/markdown-chunks.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });
const binding = {
  repositoryId: 'repo-md',
  workspaceId: 'ws-md',
  revisionDigest: computeFileDigest('rev-md'),
  policyDigest: computeFileDigest('pol-md'),
};
const manifestDigest = computeFileDigest('manifest-md');

function makeMarkdownSource(path: string, source: string) {
  const originalByteDigest = computeFileDigest(source);
  const lines = source ? source.split('\n') : [];
  const repository = {
    async checkBinding() {
      return { status: 'ok' as const, binding };
    },
    async readSpan({ startLine, endLine }: { startLine: number; endLine: number }): Promise<SpanResultV1> {
      if (startLine > lines.length) return { status: 'invalid', reasonCode: 'out-of-range' };
      const excerpt = lines.slice(startLine - 1, endLine).join('\n');
      return {
        status: 'ok',
        span: {
          path,
          range: { startLine, endLine },
          excerpt,
          evidenceId: 'ev',
          snapshotId: 'snap-md',
          manifestDigest,
          originalByteDigest,
          excerptDigest: computeFileDigest(excerpt),
          truncation: { kind: 'none' },
          identity: {
            binding,
            taskId: 't-md',
            sessionId: 's-md',
            runId: 'r-md',
            questionId: 'q-md',
            configDigest: computeFileDigest('cfg-md'),
          },
        },
      };
    },
  };
  return {
    file: { path, fileType: 'documentation' as const, lineCount: lines.length, originalByteDigest },
    binding,
    snapshotId: 'snap-md',
    manifestDigest,
    repository,
    pageLines: 60,
    maxSourceBytes: 64000,
    maxChunks: 200,
  };
}

test('splitMarkdownSections splits by ATX headings, preserves breadcrumbs, and ignores hashes inside fenced code blocks', () => {
  const md = [
    '# Flight Guide',
    '',
    '```python',
    '# Not a heading inside backtick fence',
    'def demo():',
    '    return 1',
    '```',
    '',
    '~~~bash',
    '# Not a heading inside tilde fence',
    'echo ok',
    '~~~',
    '',
    '## Setup',
    'Install deps.',
    '',
    '### Running Agent ###',
    'Run react or hybrid mode.',
  ].join('\n');

  const sections = splitMarkdownSections(md.split('\n'));
  assert.equal(sections.length, 3);
  assert.deepEqual(
    sections.map(s => ({ headingPath: s.headingPath, startLine: s.startLine, endLine: s.endLine })),
    [
      { headingPath: '# Flight Guide', startLine: 1, endLine: 13 },
      { headingPath: '# Flight Guide > ## Setup', startLine: 14, endLine: 16 },
      { headingPath: '# Flight Guide > ## Setup > ### Running Agent', startLine: 17, endLine: 18 },
    ],
  );
});

test('buildQuestionChunks embeds Markdown heading breadcrumbs while keeping symbol metadata null and splitting oversized sections by paragraph', async () => {
  const embedding = createControlledQuestionEmbedding(
    { id: 'md-fixture/1', dimension: 2, maxTokens: 512 },
    text => Array.from({ length: Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12)) }, () => 1),
    () => [1, 0],
  );
  const longParaA = Array.from({ length: 35 }, (_, i) => `Paragraph one line ${i + 1} covering circuit tuning details.`).join('\n');
  const longParaB = Array.from({ length: 35 }, (_, i) => `Paragraph two line ${i + 1} covering TLS rotation details.`).join('\n');
  const md = `# Architecture\n\n## Details\n${longParaA}\n\n${longParaB}\n\n## Final\nShort final note.`;

  const built = await buildQuestionChunks(makeMarkdownSource('docs/guide.md', md), embedding, control());
  assert.equal(built.file.coverage, 'complete');
  assert.ok(built.chunks.length >= 3);
  for (const chunk of built.chunks) {
    assert.equal(chunk.metadata.kind, 'documentation');
    assert.equal(chunk.metadata.symbolName, null);
    assert.equal(chunk.metadata.qualifiedSymbolName, null);
    assert.equal(chunk.metadata.definition, null);
    const payload = JSON.parse(chunk.embeddingInput.text) as { heading?: string };
    assert.ok(typeof payload.heading === 'string' && payload.heading.startsWith('# Architecture'));
  }
  const finalChunk = built.chunks[built.chunks.length - 1];
  assert.ok(finalChunk);
  const finalPayload = JSON.parse(finalChunk.embeddingInput.text) as { heading?: string };
  assert.equal(finalPayload.heading, '# Architecture > ## Final');
});

test('buildQuestionChunks keeps compact H2+H3 sections whole while recursively splitting oversized H2 sections into H3 children', async () => {
  const embedding = createControlledQuestionEmbedding(
    { id: 'md-hier/1', dimension: 2, maxTokens: 512 },
    text => Array.from({ length: Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / 12)) }, () => 1),
    () => [1, 0],
  );
  const longSubA = Array.from({ length: 34 }, (_, i) => `SubA line ${i + 1} with detail`).join('\n');
  const longSubB = Array.from({ length: 34 }, (_, i) => `SubB line ${i + 1} with detail`).join('\n');
  const md = [
    '# Root',
    '',
    '## Compact Section',
    'Intro text',
    '### Part One',
    'First option',
    '### Part Two',
    'Second option',
    '',
    '## Huge Section',
    'Overview',
    '### Deep Sub A',
    longSubA,
    '### Deep Sub B',
    longSubB,
  ].join('\n');

  const built = await buildQuestionChunks(makeMarkdownSource('docs/hier.md', md), embedding, control());
  assert.equal(built.file.coverage, 'complete');
  // Compact H2 (`## Compact Section` lines 3-9) fits whole in 1 chunk
  const compact = built.chunks.find(c => c.metadata.startLine === 3);
  assert.ok(compact);
  assert.equal(compact.metadata.endLine, 9);
  assert.equal((JSON.parse(compact.embeddingInput.text) as { heading?: string }).heading, '# Root > ## Compact Section');

  // Oversized H2 (`## Huge Section`) splits into intro + ### Deep Sub A + ### Deep Sub B
  const subA = built.chunks.find(c => (JSON.parse(c.embeddingInput.text) as { heading?: string }).heading === '# Root > ## Huge Section > ### Deep Sub A');
  const subB = built.chunks.find(c => (JSON.parse(c.embeddingInput.text) as { heading?: string }).heading === '# Root > ## Huge Section > ### Deep Sub B');
  assert.ok(subA && subB);
});

test('splitMarkdownSections drops oldest ancestor headings before the leaf when breadcrumb exceeds 256 characters', () => {
  const top = 'TopSection '.repeat(12).trim();
  const mid = 'MiddleSection '.repeat(10).trim();
  const leaf = 'SpecificLeafHeading';
  const deepMd = [`# ${top}`, `## ${mid}`, `### ${leaf}`, 'Body under deep heading.'].join('\n');
  const sections = splitMarkdownSections(deepMd.split('\n'));
  const leafSection = sections[2];
  assert.ok(leafSection?.headingPath);
  assert.ok(leafSection.headingPath.length <= 256);
  assert.ok(leafSection.headingPath.endsWith(`### ${leaf}`));
  assert.ok(!leafSection.headingPath.startsWith('# TopSection'));

  const hugeLeaf = 'VeryLongLeafTitle '.repeat(20).trim();
  const singleLeaf = splitMarkdownSections([`# ${hugeLeaf}`, 'Body.'])[0];
  assert.ok(singleLeaf?.headingPath);
  assert.equal(singleLeaf.headingPath.length <= 256, true);
  assert.ok(singleLeaf.headingPath.startsWith('# VeryLongLeafTitle'));
});

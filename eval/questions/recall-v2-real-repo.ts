/** Real open-source Python repository corpus loader and diagnostic V2 benchmark inventory. */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { QuestionIndexedFileTypeV1 } from '../../src/contracts/questions/contracts.ts';
import { isProtectedPath } from '../../src/contracts/foundation/uc03.ts';
import { containsProtectedContent } from '../../src/foundation/docker-workspace-policy.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { buildNamedCorpusSnapshot, stripKeys, type CorpusEntry } from './recall-v2-corpus.ts';
import { projectRetrievalBenchmarkPublicCase } from './recall-validation.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, questionEvaluationDigest } from './types.ts';
import type { QuestionRetrievalBenchmarkCaseV2, QuestionRetrievalBenchmarkInventoryV2, QuestionRetrievalPostEditSpecV1 } from './types.ts';

export const REAL_REPO_INVENTORY_ID = 'uc02-retrieval-benchmark-v2-flight-agent';
export const REAL_REPO_REPOSITORY_ID = 'se373-flight-agent';
export const REAL_REPO_SOURCE_PIN = Object.freeze({
  repositoryUrl: 'https://github.com/quocthai912/SE373-Flight-Agent',
  commitSha: 'eb69398e0c1a3656eb4dbc93545aeba58ca3978f',
});

export interface FlightAgentCorpusPair {
  readonly v1: RetrievalBenchmarkCorpusSnapshot;
  readonly v2: RetrievalBenchmarkCorpusSnapshot;
  readonly postEditSpec: QuestionRetrievalPostEditSpecV1;
  readonly stats: {
    readonly v1Files: number;
    readonly v1Lines: number;
    readonly v2Files: number;
    readonly v2Lines: number;
  };
}

const SKIP_DIRS = new Set(['.git', '__pycache__', '.venv', 'venv', '.pytest_cache', 'node_modules']);

function classifyRepoFile(relPath: string): QuestionIndexedFileTypeV1 | undefined {
  if (relPath.endsWith('.py')) return relPath.startsWith('tests/') ? 'python-test' : 'python-source';
  if (relPath.endsWith('.md')) return 'documentation';
  if (relPath === 'requirements.txt' || relPath.endsWith('.json')) return 'configuration';
  return undefined;
}

function collectRepoEntries(rootDir: string): readonly CorpusEntry[] {
  const entries: CorpusEntry[] = [];
  const walk = (dir: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) walk(join(dir, item.name));
        continue;
      }
      if (!item.isFile()) continue;
      const fullPath = join(dir, item.name);
      const relPath = relative(rootDir, fullPath).replace(/\\/gu, '/');
      if (isProtectedPath(relPath)) continue;
      const fileType = classifyRepoFile(relPath);
      if (!fileType) continue;
      const content = readFileSync(fullPath, 'utf8');
      if (Buffer.byteLength(content, 'utf8') === 0 || content.includes('\0') || containsProtectedContent(content)) continue;
      entries.push([relPath, content, fileType]);
    }
  };
  walk(rootDir);
  return entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

function buildUpdatedConfig(raw: string): string {
  const lineSep = raw.includes('\r\n') ? '\r\n' : '\n';
  return (
    [
      '"""',
      'Định nghĩa cấu hình dùng chung cho API Key, Model và Timeout của Flight Agent',
      '"""',
      '',
      'import os',
      'from dataclasses import dataclass',
      '',
      'from dotenv import load_dotenv',
      '',
      '',
      '@dataclass(frozen=True)',
      'class AppConfig:',
      '    """Cấu hình dùng chung của ứng dụng sau cập nhật."""',
      '',
      '    api_key: str',
      '    model_name: str',
      '    timeout_seconds: int = 30',
      '',
      '',
      'def load_config() -> AppConfig:',
      '    """Đọc cấu hình và timeout mặc định 30 giây từ biến môi trường."""',
      '    load_dotenv()',
      '',
      '    api_key = os.getenv("API_KEY")',
      '    model_name = os.getenv("FLIGHT_AGENT_MODEL")',
      '    timeout_seconds = int(os.getenv("FLIGHT_AGENT_TIMEOUT_SECONDS", "30"))',
      '',
      '    missing = []',
      '',
      '    if not api_key:',
      '        missing.append("API_KEY")',
      '',
      '    if not model_name:',
      '        missing.append("FLIGHT_AGENT_MODEL")',
      '',
      '    if missing:',
      '        raise ValueError(',
      '            "Missing required environment variables: " + ", ".join(missing)',
      '        )',
      '',
      '    return AppConfig(',
      '        api_key=api_key,',
      '        model_name=model_name,',
      '        timeout_seconds=timeout_seconds,',
      '    )',
    ].join(lineSep) + (raw.endsWith('\n') ? lineSep : '')
  );
}

function collectPinnedCommitEntries(repoDir: string, commitSha: string): readonly CorpusEntry[] {
  const stats = statSync(repoDir, { throwIfNoEntry: false });
  if (!stats?.isDirectory()) throw new Error('Missing SE373-Flight-Agent directory: ' + repoDir);
  const gitDir = statSync(join(repoDir, '.git'), { throwIfNoEntry: false });
  if (!gitDir) throw new Error('Missing .git metadata for pinned repository checkout: ' + repoDir);
  const head = execFileSync('git', ['-C', repoDir, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();
  if (head !== commitSha) {
    throw new Error(`SE373-Flight-Agent commit mismatch: expected ${commitSha}, got ${head}`);
  }
  const treeRaw = execFileSync('git', ['-C', repoDir, 'ls-tree', '-r', '-z', '--name-only', commitSha], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  const entries: CorpusEntry[] = [];
  for (const relPath of treeRaw.split('\0')) {
    if (!relPath) continue;
    if (relPath.split('/').some(segment => SKIP_DIRS.has(segment)) || isProtectedPath(relPath)) continue;
    const fileType = classifyRepoFile(relPath);
    if (!fileType) continue;
    const blob = execFileSync('git', ['-C', repoDir, 'cat-file', 'blob', `${commitSha}:${relPath}`], {
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (blob.length === 0 || blob.includes(0)) continue;
    const content = blob.toString('utf8');
    if (containsProtectedContent(content)) continue;
    entries.push([relPath, content, fileType]);
  }
  return entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

function buildFlightAgentCorpusPair(v1Entries: readonly CorpusEntry[]): FlightAgentCorpusPair {
  const deletedPath = 'tests/test_models.py';
  const modifiedPath = 'flight_agent/config.py';
  const addedPath = 'flight_agent/refund.py';
  const originalConfig = v1Entries.find(([path]) => path === modifiedPath)?.[1];
  if (!originalConfig) throw new Error('Missing flight_agent/config.py in real repo checkout');
  const updatedConfig = buildUpdatedConfig(originalConfig);
  const refundModule =
    [
      '"""Refund issuance handler for cancelled flight bookings."""',
      '',
      'def issue_booking_refund(booking_code: str, reason: str) -> dict:',
      '    """Record a validated refund entry for a cancelled flight reservation."""',
      '    return {"booking_code": booking_code, "reason": reason, "refunded": True}',
    ].join('\n') + '\n';

  const v2Entries: CorpusEntry[] = v1Entries
    .filter(([path]) => path !== deletedPath && path !== modifiedPath)
    .concat([
      [modifiedPath, updatedConfig, 'python-source'],
      [addedPath, refundModule, 'python-source'],
    ]);
  const v1 = buildNamedCorpusSnapshot(REAL_REPO_REPOSITORY_ID, v1Entries);
  const v2 = buildNamedCorpusSnapshot(REAL_REPO_REPOSITORY_ID, v2Entries);
  const countLines = (snap: RetrievalBenchmarkCorpusSnapshot) => [...snap.files.values()].reduce((sum, file) => sum + file.content.trimEnd().split(/\r?\n/u).length, 0);
  const postEditSpec: QuestionRetrievalPostEditSpecV1 = {
    previousRevisionDigest: v1.revisionDigest,
    expectedUnchangedPaths: v1Entries
      .map(([path]) => path)
      .filter(path => path !== deletedPath && path !== modifiedPath)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedChangedPaths: [modifiedPath, addedPath].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedDeletedPaths: [deletedPath],
  };
  return freezeQuestionEvaluation({
    v1,
    v2,
    postEditSpec,
    stats: {
      v1Files: v1.files.size,
      v1Lines: countLines(v1),
      v2Files: v2.files.size,
      v2Lines: countLines(v2),
    },
  });
}

/** Loads tracked blobs from a specific git commit into deterministic v1 and non-destructive in-memory v2 snapshots. */
export function loadPinnedFlightAgentCorpus(repoDir: string, commitSha: string): FlightAgentCorpusPair {
  return buildFlightAgentCorpusPair(collectPinnedCommitEntries(repoDir, commitSha));
}

/** Loads the pinned SE373-Flight-Agent checkout commit into deterministic v1 and in-memory v2 snapshots. */
export function loadFlightAgentBenchmarkCorpus(repoDir: string): FlightAgentCorpusPair {
  return loadPinnedFlightAgentCorpus(repoDir, REAL_REPO_SOURCE_PIN.commitSha);
}

/** Loads an unpinned source directory fixture for controlled unit tests only (never use for pinned benchmark runs). */
export function loadFlightAgentCorpusFixture(repoDir: string): FlightAgentCorpusPair {
  const stats = statSync(repoDir, { throwIfNoEntry: false });
  if (!stats?.isDirectory()) throw new Error('Missing SE373-Flight-Agent directory: ' + repoDir);
  return buildFlightAgentCorpusPair(collectRepoEntries(repoDir));
}

/** Creates the 12-case diagnostic retrieval inventory over the pinned SE373-Flight-Agent corpus. */
export function createFlightAgentBenchmarkInventory(
  corpus: FlightAgentCorpusPair,
  embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number },
): QuestionRetrievalBenchmarkInventoryV2 {
  const { v1, v2, postEditSpec } = corpus;
  const digestOf = (snapshot: RetrievalBenchmarkCorpusSnapshot, path: string): string => {
    const file = snapshot.files.get(path);
    if (!file) throw new Error('Missing real repo corpus path: ' + path);
    return file.originalByteDigest;
  };
  const v1Gold = (path: string, startLine: number, endLine: number, requiredForFamily = true) => ({
    revisionDigest: v1.revisionDigest,
    path,
    fileDigest: digestOf(v1, path),
    startLine,
    endLine,
    requiredForFamily,
  });
  const v2Gold = (path: string, startLine: number, endLine: number, requiredForFamily = true) => ({
    revisionDigest: v2.revisionDigest,
    path,
    fileDigest: digestOf(v2, path),
    startLine,
    endLine,
    requiredForFamily,
  });
  const rawCases: readonly Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'>[] = [
    {
      caseId: 'v2-real-exact-01',
      family: 'exact-function-location',
      language: 'en',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'What does check_completion in FlightAgentHarness verify before returning complete?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('flight_agent/harness.py', 137, 157)],
    },
    {
      caseId: 'v2-real-exact-02',
      family: 'exact-function-location',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Quy trình kiểm tra xem một chuyến bay có đáp ứng ngày, giờ khởi hành và giá tối đa của người dùng nằm ở đâu?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('flight_agent/models.py', 48, 64)],
    },
    {
      caseId: 'v2-real-flow-01',
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Trace how HybridFlightAgent calls _create_replan and how FlightAgentHarness runs execute_book_seat and execute_pay.',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('flight_agent/hybrid_agent.py', 76, 104), v1Gold('flight_agent/harness.py', 85, 97), v1Gold('flight_agent/harness.py', 99, 119)],
    },
    {
      caseId: 'v2-real-flow-02',
      family: 'cross-file-call-flow',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Hàm create_agent trong main.py khởi tạo ReActFlightAgent và PlanThenExecuteFlightAgent với FlightAgentHarness như thế nào?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('main.py', 44, 67), v1Gold('flight_agent/harness.py', 22, 29), v1Gold('flight_agent/plan_execute_agent.py', 58, 65)],
    },
    {
      caseId: 'v2-real-flow-03',
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand: 'small',
      required: false,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'How does the system search matching airline schedules and reserve a booking entry before marking payment complete?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('flight_agent/tools.py', 94, 113, false), v1Gold('flight_agent/tools.py', 116, 140, false), v1Gold('flight_agent/tools.py', 143, 160, false)],
    },
    {
      caseId: 'v2-real-config-01',
      family: 'run-or-config-guidance',
      language: 'en',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'What dependencies are pinned in requirements.txt and how does load_config validate environment variables?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('requirements.txt', 1, 6), v1Gold('flight_agent/config.py', 19, 42)],
    },
    {
      caseId: 'v2-real-config-02',
      family: 'run-or-config-guidance',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Tài liệu hướng dẫn tạo môi trường ảo, cài thư viện và chạy ba mẫu tác nhân đặt vé máy bay nằm ở đâu?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('README.md', 151, 170)],
    },
    {
      caseId: 'v2-real-post-edit-01',
      family: 'post-edit-question',
      language: 'en',
      sizeBand: 'small',
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'After the recent repository update, how are invalid booking refunds recorded for cancelled reservations?',
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold('flight_agent/refund.py', 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: 'v2-real-post-edit-02',
      family: 'post-edit-question',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Sau khi cập nhật, load_config và issue_booking_refund trả về dữ liệu gì?',
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold('flight_agent/config.py', 20, 44), v2Gold('flight_agent/refund.py', 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: 'v2-real-post-edit-03',
      family: 'post-edit-question',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Sau khi cập nhật cấu hình ứng dụng, các biến môi trường bắt buộc và thời gian chờ được đọc thế nào?',
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold('flight_agent/config.py', 20, 44)],
      postEdit: postEditSpec,
    },
    {
      caseId: 'v2-real-absent-01',
      family: 'absent-functionality',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Hàm verify_baggage_weight được định nghĩa ở đâu trong repo?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: 'verify_baggage_weight',
      absenceDisposition: 'confirmed-not-found',
      goldSpans: [],
    },
    {
      caseId: 'v2-real-absent-02',
      family: 'absent-functionality',
      language: 'en',
      sizeBand: 'small',
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'real-repo-diagnostic',
      query: 'Is verify_baggage_weight implemented anywhere when coverage is incomplete?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: 'verify_baggage_weight',
      absenceDisposition: 'incomplete-must-not-say-not-found',
      goldSpans: [],
    },
  ];
  const cases: readonly QuestionRetrievalBenchmarkCaseV2[] = rawCases.map(item =>
    freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase(stripKeys(item, 'queryStyle', 'corpusTrack'), REAL_REPO_INVENTORY_ID).caseDigest,
    }),
  );
  const body: Omit<QuestionRetrievalBenchmarkInventoryV2, 'inventoryDigest'> = {
    benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
    inventoryId: REAL_REPO_INVENTORY_ID,
    corpusTrack: 'real-repo-diagnostic',
    embeddingProfileId: embeddingProfile.id,
    embeddingDimension: embeddingProfile.dimension,
    embeddingMaxTokens: embeddingProfile.maxTokens,
    sourcePin: {
      ...REAL_REPO_SOURCE_PIN,
      manifestDigest: v1.manifestDigest,
    },
    cases,
  };
  return freezeQuestionEvaluation({ ...body, inventoryDigest: questionEvaluationDigest(body) });
}

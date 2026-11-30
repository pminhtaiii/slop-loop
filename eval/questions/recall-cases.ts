/** Pinned bilingual UC-02 retrieval benchmark corpus and 12-case development inventory. */
import type { QuestionIndexedFileTypeV1 } from '../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../src/foundation/question-repository-primitives.ts';
import { projectRetrievalBenchmarkPublicCase } from './recall-validation.ts';
import { questionEvaluationDigest, freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_VERSION } from './types.ts';
import type { QuestionRetrievalBenchmarkCaseV1, QuestionRetrievalBenchmarkInventoryV1 } from './types.ts';

export interface RetrievalBenchmarkCorpusSnapshot {
  readonly repositoryId: string;
  readonly revisionDigest: string;
  readonly manifestDigest: string;
  readonly files: ReadonlyMap<string, { readonly originalByteDigest: string; readonly content: string; readonly fileType: QuestionIndexedFileTypeV1 }>;
}

function buildCorpusSnapshot(repositoryId: string, entries: readonly [string, string, QuestionIndexedFileTypeV1][]): RetrievalBenchmarkCorpusSnapshot {
  const sorted = [...entries].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const files = new Map(sorted.map(([path, content, fileType]) => [path, Object.freeze({ originalByteDigest: computeFileDigest(content), content, fileType })]));
  const manifest = sorted.map(([path, content]) => ({ path, originalByteDigest: computeFileDigest(content) }));
  const manifestDigest = computeSourceManifestDigest(manifest);
  const revisionDigest = questionEvaluationDigest({ repositoryId, manifest });
  return Object.freeze({ repositoryId, revisionDigest, manifestDigest, files });
}

/** Deterministic v1 and post-edit v2 target trees for UC-02 retrieval evaluation. */
export function createQuestionRetrievalBenchmarkCorpus(): {
  readonly v1: RetrievalBenchmarkCorpusSnapshot;
  readonly v2: RetrievalBenchmarkCorpusSnapshot;
} {
  const srcLines = (lines: readonly string[]) => lines.join('\n') + '\n';
  const shared: readonly [string, string, QuestionIndexedFileTypeV1][] = [
    [
      'src/orders/api.py',
      srcLines([
        '"""Public order submission entry point."""',
        'from orders.store import append_order',
        'from orders.validation import normalize_order',
        '',
        'def submit_order(payload: dict) -> int:',
        '    """Validate an order, then append it and return its identifier."""',
        '    order = normalize_order(payload)',
        '    return append_order(order)',
      ]),
      'python-source',
    ],
    [
      'src/orders/validation.py',
      srcLines([
        '"""Input checks for public order submission."""',
        '',
        'def normalize_order(payload: dict) -> dict:',
        '    if not payload.get("items"):',
        '        raise ValueError("an order needs at least one item")',
        '    return {**payload, "status": "pending"}',
      ]),
      'python-source',
    ],
    [
      'src/orders/store.py',
      srcLines([
        '"""In-memory order storage used by the example repository."""',
        'ORDERS: list[dict] = []',
        '',
        'def append_order(order: dict) -> int:',
        '    record = {"id": len(ORDERS) + 1, **order}',
        '    ORDERS.append(record)',
        '    return record["id"]',
      ]),
      'python-source',
    ],
    [
      'tests/test_orders.py',
      srcLines([
        'from orders.api import submit_order',
        'from orders.store import ORDERS',
        '',
        'def test_submit_order_stores_pending_order():',
        '    identifier = submit_order({"items": ["book"]})',
        '    assert identifier == ORDERS[-1]["id"]',
        '    assert ORDERS[-1]["status"] == "pending"',
      ]),
      'python-test',
    ],
    [
      'docs/architecture.md',
      srcLines([
        '# Order flow',
        '',
        '`submit_order` in `src/orders/api.py` normalizes the payload before it calls storage.',
        'Normalization rejects an empty item list and labels accepted records as pending.',
        'The store appends the record and returns its integer identifier.',
        'Run tests with `pytest` using `testpaths = ["tests"]` configured in `pyproject.toml`.',
      ]),
      'documentation',
    ],
    [
      'pyproject.toml',
      srcLines(['[project]', 'name = "synthetic-question-target"', 'version = "0.0.0"', 'requires-python = ">=3.11"', '', '[tool.pytest.ini_options]', 'testpaths = ["tests"]']),
      'configuration',
    ],
  ];
  const lateV1 = srcLines([
    ...Array.from({ length: 240 }, (_, index) => `# Earlier module note ${String(index + 1).padStart(3, '0')}.`),
    'def retry_window_seconds(attempt: int) -> int:',
    '    """Return a five-second backoff per attempt, capped at thirty seconds."""',
    '    return min(30, attempt * 5)',
  ]);
  const lateV2 = srcLines([
    ...Array.from({ length: 240 }, (_, index) => `# Earlier module note ${String(index + 1).padStart(3, '0')}.`),
    'def retry_window_seconds(attempt: int) -> int:',
    '    """Return an updated ten-second backoff per attempt, capped at sixty seconds."""',
    '    return min(60, attempt * 10)',
  ]);
  const legacyV1 = srcLines(['"""Deprecated legacy helper removed in v2."""', 'def legacy_export_orders() -> list[dict]:', '    return []']);
  const auditV2 = srcLines([
    '"""Audit trail recording for newly submitted orders."""',
    '',
    'def record_order_audit(order_id: int, status: str) -> dict:',
    '    """Create an immutable audit entry for a stored order."""',
    '    return {"order_id": order_id, "status": status}',
  ]);

  const v1 = buildCorpusSnapshot('question-retrieval-benchmark', [...shared, ['src/late_definition.py', lateV1, 'python-source'], ['src/orders/legacy.py', legacyV1, 'python-source']]);
  const v2 = buildCorpusSnapshot('question-retrieval-benchmark', [...shared, ['src/late_definition.py', lateV2, 'python-source'], ['src/orders/audit.py', auditV2, 'python-source']]);
  return Object.freeze({ v1, v2 });
}

/** Creates the pinned bilingual UC-02 retrieval benchmark inventory covering all five mandatory scenario families. */
export function createQuestionRetrievalBenchmarkInventory(embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number }): QuestionRetrievalBenchmarkInventoryV1 {
  const { v1, v2 } = createQuestionRetrievalBenchmarkCorpus();
  const digestOf = (snapshot: RetrievalBenchmarkCorpusSnapshot, path: string): string => {
    const file = snapshot.files.get(path);
    if (!file) throw new Error('Missing retrieval benchmark corpus path: ' + path);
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
  const unchangedPaths = ['docs/architecture.md', 'pyproject.toml', 'src/orders/api.py', 'src/orders/store.py', 'src/orders/validation.py', 'tests/test_orders.py'];
  const postEditSpec = {
    previousRevisionDigest: v1.revisionDigest,
    expectedUnchangedPaths: unchangedPaths,
    expectedChangedPaths: ['src/late_definition.py', 'src/orders/audit.py'],
    expectedDeletedPaths: ['src/orders/legacy.py'],
  };
  const rawCases: readonly Omit<QuestionRetrievalBenchmarkCaseV1, 'caseDigest'>[] = [
    {
      caseId: 'ret-exact-01',
      family: 'exact-function-location',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'What does submit_order do?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/orders/api.py', 5, 8)],
    },
    {
      caseId: 'ret-exact-02',
      family: 'exact-function-location',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Hàm normalize_order kiểm tra và trả về gì?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/orders/validation.py', 3, 6)],
    },
    {
      caseId: 'ret-exact-03',
      family: 'exact-function-location',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'How does retry_window_seconds compute the backoff cap?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/late_definition.py', 241, 243)],
    },
    {
      caseId: 'ret-flow-01',
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Trace order submission from submit_order through validation normalize_order and storage append_order.',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/orders/api.py', 5, 8), v1Gold('src/orders/validation.py', 3, 6), v1Gold('src/orders/store.py', 4, 7)],
    },
    {
      caseId: 'ret-flow-02',
      family: 'cross-file-call-flow',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Luồng xử lý từ submit_order đến append_order được kiểm thử trong test_submit_order_stores_pending_order như thế nào?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/orders/api.py', 5, 8), v1Gold('src/orders/store.py', 4, 7), v1Gold('tests/test_orders.py', 4, 7)],
    },
    {
      caseId: 'ret-flow-03',
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand: 'small',
      required: false,
      query: 'Where are empty purchases rejected before being appended to in-memory storage?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('src/orders/api.py', 5, 8, false), v1Gold('src/orders/validation.py', 3, 6, false)],
    },
    {
      caseId: 'ret-config-01',
      family: 'run-or-config-guidance',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Which Python version is required and where are pytest testpaths configured in pyproject.toml?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('pyproject.toml', 1, 7)],
    },
    {
      caseId: 'ret-config-02',
      family: 'run-or-config-guidance',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Hướng dẫn chạy pytest và tài liệu kiến trúc luồng đơn hàng nằm ở đâu?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('docs/architecture.md', 1, 6)],
    },
    {
      caseId: 'ret-post-edit-01',
      family: 'post-edit-question',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'In the updated repository, what does retry_window_seconds return and what audit record does record_order_audit create?',
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold('src/late_definition.py', 241, 243), v2Gold('src/orders/audit.py', 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: 'ret-post-edit-02',
      family: 'post-edit-question',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Sau khi cập nhật, hàm record_order_audit tạo bản ghi kiểm toán như thế nào?',
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold('src/orders/audit.py', 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: 'ret-absent-01',
      family: 'absent-functionality',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Hàm encrypt_order_payload được định nghĩa ở đâu trong repo?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: 'encrypt_order_payload',
      absenceDisposition: 'confirmed-not-found',
      goldSpans: [],
    },
    {
      caseId: 'ret-absent-02',
      family: 'absent-functionality',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Is encrypt_order_payload implemented anywhere when coverage is incomplete?',
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: 'encrypt_order_payload',
      absenceDisposition: 'incomplete-must-not-say-not-found',
      goldSpans: [],
    },
  ];
  const cases: readonly QuestionRetrievalBenchmarkCaseV1[] = rawCases.map(item =>
    freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase(item, 'uc02-retrieval-benchmark-v1').caseDigest,
    }),
  );
  const body: Omit<QuestionRetrievalBenchmarkInventoryV1, 'inventoryDigest'> = {
    benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_VERSION,
    inventoryId: 'uc02-retrieval-benchmark-v1',
    embeddingProfileId: embeddingProfile.id,
    embeddingDimension: embeddingProfile.dimension,
    embeddingMaxTokens: embeddingProfile.maxTokens,
    cases,
  };
  return freezeQuestionEvaluation({ ...body, inventoryDigest: questionEvaluationDigest(body) });
}

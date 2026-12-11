/** Approved independent 20-case Golden Dataset `uc02-retrieval-golden-v2` over pinned SE373-Flight-Agent (Step 5 lock). */
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { buildNamedCorpusSnapshot, stripKeys, type CorpusEntry } from './recall-v2-corpus.ts';
import { REAL_REPO_REPOSITORY_ID, REAL_REPO_SOURCE_PIN, type FlightAgentCorpusPair } from './recall-v2-real-repo.ts';
import { projectRetrievalBenchmarkPublicCase } from './recall-validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION } from './types.ts';
import type { QuestionGoldSpanV1, QuestionRetrievalBenchmarkCaseV2, QuestionRetrievalLanguage, QuestionRetrievalPostEditSpecV1, QuestionRetrievalQueryStyle } from './types.ts';
import type { GoldenRetrievalCase, GoldenScenarioGroup, GoldenUnanswerableKind } from './recall-golden-cases.ts';

export const GOLDEN_V2_INVENTORY_ID = 'uc02-retrieval-golden-v2';
export const GOLDEN_V2_DATASET_ROLE = 'golden' as const;

export interface GoldenRetrievalV2Inventory {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION;
  readonly inventoryId: typeof GOLDEN_V2_INVENTORY_ID;
  readonly sourcePin: {
    readonly repositoryUrl: string;
    readonly commitSha: string;
    readonly v1ManifestDigest: string;
    readonly v2ManifestDigest: string;
  };
  readonly embeddingProfileId: string;
  readonly embeddingDimension: number;
  readonly embeddingMaxTokens: number;
  readonly postEditSpec: QuestionRetrievalPostEditSpecV1;
  readonly cases: readonly GoldenRetrievalCase[];
  readonly inventoryDigest: string;
}

function digestOf(snapshot: RetrievalBenchmarkCorpusSnapshot, path: string): string {
  const file = snapshot.files.get(path);
  if (!file) throw new Error(`Missing golden-v2 corpus path: ${path}`);
  return file.originalByteDigest;
}

function span(snapshot: RetrievalBenchmarkCorpusSnapshot, path: string, startLine: number, endLine: number, requiredForFamily = true): QuestionGoldSpanV1 {
  return {
    revisionDigest: snapshot.revisionDigest,
    path,
    fileDigest: digestOf(snapshot, path),
    startLine,
    endLine,
    requiredForFamily,
  };
}

/**
 * Derives an independent non-destructive in-memory `v2Golden` snapshot on top of pinned `v1` without reusing
 * the V2 Real / Development Dataset edit targets (`flight_agent/config.py`, `flight_agent/refund.py`).
 */
export function buildFlightAgentGoldenV2Pair(realPair: FlightAgentCorpusPair): FlightAgentCorpusPair {
  const deletedPath = 'tests/test_models.py';
  const modifiedPath = 'flight_agent/failure_modes.py';
  const addedPath = 'flight_agent/pricing.py';

  const originalFailureModes = realPair.v1.files.get(modifiedPath)?.content;
  if (!originalFailureModes) throw new Error('Missing flight_agent/failure_modes.py in pinned SE373-Flight-Agent corpus');
  const sep = originalFailureModes.includes('\r\n') ? '\r\n' : '\n';
  const timeoutHelper =
    [
      '',
      'def classify_tool_timeout(',
      '    tool_name: str,',
      '    elapsed_ms: int,',
      '    limit_ms: int = 5000,',
      ') -> dict:',
      '    """Phân loại thời gian thực thi công cụ có vượt ngưỡng giới hạn hay không."""',
      '    exceeded = elapsed_ms > limit_ms',
      '    return {',
      '        "status": "timeout_exceeded" if exceeded else "within_limit",',
      '        "tool_name": tool_name,',
      '        "elapsed_ms": elapsed_ms,',
      '        "limit_ms": limit_ms,',
      '    }',
    ].join(sep) + sep;
  const updatedFailureModes = originalFailureModes.trimEnd() + sep + timeoutHelper;

  const pricingModule =
    [
      '"""Fare and service fee calculator for flight reservations."""',
      '',
      'def calculate_total_fare(base_price: int, service_fee_bps: int = 250) -> dict:',
      '    """Compute total VND ticket price including service fee basis points."""',
      '    service_fee = (base_price * service_fee_bps) // 10_000',
      '    return {',
      '        "base_price": base_price,',
      '        "service_fee": service_fee,',
      '        "total_price": base_price + service_fee,',
      '    }',
    ].join('\n') + '\n';

  const v1Paths = [...realPair.v1.files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const v2Entries: CorpusEntry[] = v1Paths
    .filter(path => path !== deletedPath && path !== modifiedPath)
    .flatMap(path => {
      const f = realPair.v1.files.get(path);
      return f ? [[path, f.content, f.fileType] as CorpusEntry] : [];
    })
    .concat([
      [modifiedPath, updatedFailureModes, 'python-source'],
      [addedPath, pricingModule, 'python-source'],
    ]);

  const v2 = buildNamedCorpusSnapshot(REAL_REPO_REPOSITORY_ID, v2Entries);
  const countLines = (snap: RetrievalBenchmarkCorpusSnapshot) => [...snap.files.values()].reduce((sum, file) => sum + file.content.trimEnd().split(/\r?\n/u).length, 0);
  const postEditSpec: QuestionRetrievalPostEditSpecV1 = {
    previousRevisionDigest: realPair.v1.revisionDigest,
    expectedUnchangedPaths: v1Paths.filter(path => path !== deletedPath && path !== modifiedPath),
    expectedChangedPaths: [modifiedPath, addedPath].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedDeletedPaths: [deletedPath],
  };

  return freezeQuestionEvaluation({
    v1: realPair.v1,
    v2,
    postEditSpec,
    stats: {
      v1Files: realPair.v1.files.size,
      v1Lines: countLines(realPair.v1),
      v2Files: v2.files.size,
      v2Lines: countLines(v2),
    },
  });
}

/**
 * Builds the approved independent 20-case `uc02-retrieval-golden-v2` inventory over pinned SE373-Flight-Agent.
 * Zero question or gold-span overlap with Development Dataset (`uc02-retrieval-golden-v1`), V2 Real, or Extension V2.1.
 */
export function createRetrievalGoldenV2Inventory(
  goldenPair: FlightAgentCorpusPair,
  embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number },
): GoldenRetrievalV2Inventory {
  const { v1, v2, postEditSpec } = goldenPair;
  const g1 = (path: string, startLine: number, endLine: number, required = true) => span(v1, path, startLine, endLine, required);
  const g2 = (path: string, startLine: number, endLine: number, required = true) => span(v2, path, startLine, endLine, required);

  type RawGolden = Omit<GoldenRetrievalCase, 'caseDigest'>;
  const pos = (
    caseId: string,
    goldenGroup: Exclude<GoldenScenarioGroup, 'unanswerable'>,
    family: QuestionRetrievalBenchmarkCaseV2['family'],
    language: QuestionRetrievalLanguage,
    queryStyle: QuestionRetrievalQueryStyle,
    query: string,
    goldSpans: readonly QuestionGoldSpanV1[],
    useV2 = false,
  ): RawGolden => {
    const target = useV2 ? v2 : v1;
    return {
      caseId,
      goldenGroup,
      family,
      language,
      sizeBand: 'small',
      required: true,
      queryStyle,
      corpusTrack: 'real-repo-diagnostic',
      query,
      repositoryId: target.repositoryId,
      revisionDigest: target.revisionDigest,
      manifestDigest: target.manifestDigest,
      goldSpans,
      ...(useV2 ? { postEdit: postEditSpec } : {}),
    };
  };

  const unans = (
    caseId: string,
    unanswerableKind: GoldenUnanswerableKind,
    language: QuestionRetrievalLanguage,
    queryStyle: QuestionRetrievalQueryStyle,
    query: string,
    staticLookup?: string,
  ): RawGolden => ({
    caseId,
    goldenGroup: 'unanswerable',
    unanswerableKind,
    family: 'absent-functionality',
    language,
    sizeBand: 'small',
    required: true,
    queryStyle,
    corpusTrack: 'real-repo-diagnostic',
    query,
    repositoryId: v1.repositoryId,
    revisionDigest: v1.revisionDigest,
    manifestDigest: v1.manifestDigest,
    goldSpans: [],
    absenceDisposition: unanswerableKind === 'confirmed-not-found' ? 'confirmed-not-found' : 'incomplete-must-not-say-not-found',
    ...(staticLookup !== undefined ? { staticLookup } : {}),
  });

  const rawCases: readonly RawGolden[] = [
    // 1. Exact symbol / symbol+path (3 cases: 2 EN / 1 VI)
    pos(
      'g2-exact-01',
      'exact-symbol-path',
      'exact-function-location',
      'en',
      'identifier',
      'How does check_constraints in flight_agent/harness.py validate a flight against user constraints and report not_found or constraint_violation?',
      [g1('flight_agent/harness.py', 38, 60)],
    ),
    pos('g2-exact-02', 'exact-symbol-path', 'exact-function-location', 'vi', 'identifier', 'Hàm create_model trong main.py khởi tạo mô hình ChatGoogleGenerativeAI từ AppConfig như thế nào?', [
      g1('main.py', 15, 21),
    ]),
    pos(
      'g2-exact-03',
      'exact-symbol-path',
      'exact-function-location',
      'en',
      'paraphrase-no-identifier',
      'Where are the passenger route, travel date, departure cutoff, and maximum VND budget formatted into a single prompt sentence?',
      [g1('flight_agent/models.py', 40, 46)],
    ),

    // 2. Cross-file call flow (4 cases: 2 EN / 2 VI — every case spans 2 distinct files)
    pos(
      'g2-flow-01',
      'cross-file-flow',
      'cross-file-call-flow',
      'en',
      'identifier',
      'How does main in main.py clear prior bookings via reset_booking_store in flight_agent/tools.py before running the selected agent?',
      [g1('main.py', 86, 106), g1('flight_agent/tools.py', 88, 90)],
    ),
    pos(
      'g2-flow-02',
      'cross-file-flow',
      'cross-file-call-flow',
      'vi',
      'paraphrase-no-identifier',
      'Khi khởi tạo tác nhân ReAct và bộ phát hiện vòng lặp vô hạn, các giới hạn số bước tối đa, ngưỡng lặp và kích thước cửa sổ được kiểm tra hợp lệ ở đâu?',
      [g1('flight_agent/react_agent.py', 26, 46), g1('flight_agent/failure_modes.py', 11, 24)],
    ),
    pos(
      'g2-flow-03',
      'cross-file-flow',
      'cross-file-call-flow',
      'en',
      'identifier',
      'How does evaluate_pattern in evaluation/evaluate.py run the plan_then_execute pattern, and how does PlanThenExecuteFlightAgent.run handle planning errors?',
      [g1('evaluation/evaluate.py', 429, 486), g1('flight_agent/plan_execute_agent.py', 291, 312)],
    ),
    pos(
      'g2-flow-04',
      'cross-file-flow',
      'cross-file-call-flow',
      'vi',
      'paraphrase-no-identifier',
      'Quy trình chạy đánh giá toàn bộ các kịch bản và mẫu tác nhân được điều phối ở đâu, và cấu trúc dữ liệu mô tả mỗi kịch bản đánh giá gồm những trường nào?',
      [g1('evaluation/evaluate.py', 492, 505), g1('evaluation/scenarios.py', 12, 21)],
    ),

    // 3. Config / Architecture / Markdown heading (4 cases: 2 VI / 2 EN)
    pos(
      'g2-doc-01',
      'config-architecture-docs',
      'run-or-config-guidance',
      'vi',
      'paraphrase-no-identifier',
      'Báo cáo kỹ thuật giải thích hai giới hạn nào liên quan đến việc tỷ lệ thành công không phản ánh đủ hành vi an toàn và việc chưa dùng LangGraph trong bản cài đặt?',
      [g1('report/report.md', 902, 906), g1('report/report.md', 908, 913)],
    ),
    pos(
      'g2-doc-02',
      'config-architecture-docs',
      'run-or-config-guidance',
      'en',
      'paraphrase-no-identifier',
      "In the technical report's pattern comparison, what are the documented strengths and weaknesses of the ReAct and Hybrid patterns?",
      [g1('report/report.md', 709, 723), g1('report/report.md', 739, 756)],
    ),
    pos(
      'g2-doc-03',
      'config-architecture-docs',
      'run-or-config-guidance',
      'vi',
      'paraphrase-no-identifier',
      'Tài liệu báo cáo nêu những thành phần nào của LangChain đang được sử dụng trực tiếp và lý do vòng lặp tác nhân được viết bằng Python thay vì LangGraph?',
      [g1('report/report.md', 157, 169)],
    ),
    pos(
      'g2-doc-04',
      'config-architecture-docs',
      'run-or-config-guidance',
      'en',
      'paraphrase-no-identifier',
      'Which evaluation metrics are listed in the technical report, and how are planning-stage flight searches counted in tool calls for Plan-then-Execute and Hybrid?',
      [g1('report/report.md', 601, 618)],
    ),

    // 4. Lexical / BM25-heavy & File-purpose (3 cases: 1 EN / 2 VI — zero symbol/path strings on #12 and #13)
    pos(
      'g2-lex-01',
      'lexical-bm25-file-purpose',
      'exact-function-location',
      'en',
      'paraphrase-no-identifier',
      'Where are trace observation entries scanned to format the earliest non-success "plan_number" and "step" failure string and tally "constraint_violation" occurrences?',
      [g1('evaluation/evaluate.py', 225, 243), g1('evaluation/evaluate.py', 246, 261)],
    ),
    pos(
      'g2-lex-02',
      'lexical-bm25-file-purpose',
      'exact-function-location',
      'vi',
      'paraphrase-no-identifier',
      'Chỗ nào kiểm tra khóa "step", "action", "args", "observation", "plan_number" của "hybrid" và cộng "replan_count" cho nhánh này thay vì "plan_then_execute"?',
      [g1('evaluation/evaluate.py', 264, 294), g1('evaluation/evaluate.py', 334, 352)],
    ),
    pos(
      'g2-lex-03',
      'lexical-bm25-file-purpose',
      'exact-function-location',
      'vi',
      'paraphrase-no-identifier',
      'Danh sách dữ liệu chuyến bay mẫu (VN122, QH118, VJ604, VN210, VN250) và hàm đếm số lượt đặt chỗ hiện có của một chuyến bay nằm ở đâu?',
      [g1('flight_agent/tools.py', 10, 46), g1('flight_agent/tools.py', 67, 73)],
    ),

    // 5. Post-edit / Incremental refresh (2 cases: 1 VI / 1 EN on independent v2Golden)
    pos(
      'g2-edit-01',
      'post-edit-refresh',
      'post-edit-question',
      'vi',
      'identifier',
      'Sau khi cập nhật, hàm classify_tool_timeout trong flight_agent/failure_modes.py kiểm tra ngưỡng limit_ms mặc định 5000 mili giây và trả về các trường trạng thái nào?',
      [g2('flight_agent/failure_modes.py', 72, 84)],
      true,
    ),
    pos(
      'g2-edit-02',
      'post-edit-refresh',
      'post-edit-question',
      'en',
      'paraphrase-no-identifier',
      'After the incremental repository update removes the model test file, which surviving harness tests verify that a valid flight is satisfied and an overpriced flight triggers constraint_violation?',
      [g2('tests/test_harness.py', 46, 51), g2('tests/test_harness.py', 54, 59)],
      true,
    ),

    // 6. Unanswerable (4 cases: 2 EN / 2 VI; 2 confirmed-not-found + 2 out-of-scope-unanswerable)
    unans('g2-unans-01', 'confirmed-not-found', 'en', 'identifier', 'Where is cancel_flight_reservation implemented in this repository?', 'cancel_flight_reservation'),
    unans('g2-unans-02', 'confirmed-not-found', 'vi', 'identifier', 'Hàm send_booking_confirmation_email được định nghĩa ở đâu trong kho mã nguồn?', 'send_booking_confirmation_email'),
    unans(
      'g2-unans-03',
      'out-of-scope-unanswerable',
      'en',
      'paraphrase-no-identifier',
      'How does the flight booking service publish seat-change events to Apache Kafka topics and process dead-letter queues?',
    ),
    unans(
      'g2-unans-04',
      'out-of-scope-unanswerable',
      'vi',
      'paraphrase-no-identifier',
      'Hệ thống triển khai giới hạn tốc độ API bằng token bucket và cân bằng tải nhiều cụm Kubernetes trong module nào?',
    ),
  ];

  const cases: readonly GoldenRetrievalCase[] = rawCases.map(item => {
    const publicInput = stripKeys(item, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack');
    return freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase(publicInput, GOLDEN_V2_INVENTORY_ID).caseDigest,
    });
  });

  const body: Omit<GoldenRetrievalV2Inventory, 'inventoryDigest'> = {
    benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
    inventoryId: GOLDEN_V2_INVENTORY_ID,
    sourcePin: {
      ...REAL_REPO_SOURCE_PIN,
      v1ManifestDigest: v1.manifestDigest,
      v2ManifestDigest: v2.manifestDigest,
    },
    embeddingProfileId: embeddingProfile.id,
    embeddingDimension: embeddingProfile.dimension,
    embeddingMaxTokens: embeddingProfile.maxTokens,
    postEditSpec,
    cases,
  };

  return freezeQuestionEvaluation({ ...body, inventoryDigest: questionEvaluationDigest(body) });
}

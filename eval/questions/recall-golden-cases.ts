/** Development Dataset `uc02-retrieval-golden-v1` (reclassified 2026-12-04 from Golden Dataset; 20 cases over pinned SE373-Flight-Agent). */
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { REAL_REPO_SOURCE_PIN, type FlightAgentCorpusPair } from './recall-v2-real-repo.ts';
import { stripKeys } from './recall-v2-corpus.ts';
import { projectRetrievalBenchmarkPublicCase } from './recall-validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION } from './types.ts';
import type { QuestionGoldSpanV1, QuestionRetrievalBenchmarkCaseV2, QuestionRetrievalLanguage, QuestionRetrievalPostEditSpecV1, QuestionRetrievalQueryStyle } from './types.ts';

export const GOLDEN_V1_INVENTORY_ID = 'uc02-retrieval-golden-v1';
export const DEVELOPMENT_V1_DATASET_ROLE = 'development' as const;
export const DEVELOPMENT_V1_INVENTORY_ID = GOLDEN_V1_INVENTORY_ID;

export type GoldenScenarioGroup = 'exact-symbol-path' | 'cross-file-flow' | 'config-architecture-docs' | 'lexical-bm25-file-purpose' | 'post-edit-refresh' | 'unanswerable';

export type GoldenUnanswerableKind = 'confirmed-not-found' | 'out-of-scope-unanswerable';

export interface GoldenRetrievalCase extends Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'> {
  readonly caseDigest: string;
  readonly goldenGroup: GoldenScenarioGroup;
  readonly unanswerableKind?: GoldenUnanswerableKind;
}

export interface GoldenRetrievalInventory {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION;
  readonly inventoryId: typeof GOLDEN_V1_INVENTORY_ID;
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
  if (!file) throw new Error(`Missing golden corpus path: ${path}`);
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
 * Builds the 20-case `uc02-retrieval-golden-v1` inventory over pinned SE373-Flight-Agent without overlapping V2 or V2.1 real cases.
 * Reclassified on 2026-12-04 from Golden Dataset to Development Dataset for failure diagnosis and hyperparameter tuning while
 * keeping all questions, gold spans, `inventoryId`, and `inventoryDigest` bit-identical for provenance continuity.
 */
export function createRetrievalGoldenInventory(
  realPair: FlightAgentCorpusPair,
  embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number },
): GoldenRetrievalInventory {
  const { v1, v2, postEditSpec } = realPair;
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
    // 1. Exact symbol / symbol+path (3 cases: 1 EN / 2 VI)
    pos('gold-exact-01', 'exact-symbol-path', 'exact-function-location', 'en', 'identifier', 'How does check_permission in flight_agent/harness.py authorize book_seat and pay actions?', [
      g1('flight_agent/harness.py', 62, 83),
    ]),
    pos('gold-exact-02', 'exact-symbol-path', 'exact-function-location', 'vi', 'identifier', 'Hàm _find_flight trong flight_agent/harness.py tìm chuyến bay như thế nào?', [
      g1('flight_agent/harness.py', 30, 36),
    ]),
    pos('gold-exact-03', 'exact-symbol-path', 'exact-function-location', 'vi', 'paraphrase-no-identifier', 'Cơ chế cửa sổ trượt đếm số lần gọi công cụ lặp lại với cùng tham số được cài đặt ở đâu?', [
      g1('flight_agent/failure_modes.py', 26, 46),
    ]),

    // 2. Cross-file call flow (4 cases: 2 EN / 2 VI)
    pos('gold-flow-01', 'cross-file-flow', 'cross-file-call-flow', 'en', 'paraphrase-no-identifier', 'How does the ReAct tool execution wrapper catch unknown or failing tools after loop checking?', [
      g1('flight_agent/failure_modes.py', 26, 46),
      g1('flight_agent/react_agent.py', 113, 138),
    ]),
    pos(
      'gold-flow-02',
      'cross-file-flow',
      'cross-file-call-flow',
      'vi',
      'paraphrase-no-identifier',
      'Trong bộ thực thi theo kế hoạch, bước kiểm tra thứ tự hành động và thay thế mã giữ chỗ tạm thời hoạt động ra sao?',
      [g1('flight_agent/plan_execute_agent.py', 88, 136), g1('flight_agent/plan_execute_agent.py', 138, 152)],
    ),
    pos('gold-flow-03', 'cross-file-flow', 'cross-file-call-flow', 'en', 'identifier', 'How do create_handoff and format_handoff retrieve stored booking details via get_booking?', [
      g1('flight_agent/harness.py', 159, 185),
      g1('flight_agent/harness.py', 187, 201),
      g1('flight_agent/tools.py', 163, 178),
    ]),
    pos(
      'gold-flow-04',
      'cross-file-flow',
      'cross-file-call-flow',
      'vi',
      'paraphrase-no-identifier',
      'Tác nhân lai quyết định lập kế hoạch lại khi nào và bộ đánh giá đo khả năng thích nghi sau lỗi đặt chỗ ra sao?',
      [g1('flight_agent/hybrid_agent.py', 106, 116), g1('evaluation/evaluate.py', 297, 331)],
    ),

    // 3. Config / Architecture / Markdown heading (4 cases: 2 VI / 2 EN)
    pos(
      'gold-doc-01',
      'config-architecture-docs',
      'run-or-config-guidance',
      'vi',
      'paraphrase-no-identifier',
      'Báo cáo kỹ thuật giải thích lý do chọn mô hình giả lập theo kịch bản thay cho mô hình ngôn ngữ thật như thế nào?',
      [g1('report/report.md', 557, 571)],
    ),
    pos(
      'gold-doc-02',
      'config-architecture-docs',
      'run-or-config-guidance',
      'en',
      'paraphrase-no-identifier',
      'In the technical report, how are Goal Drift and State Corruption prevented before creating invalid bookings or empty flight states?',
      [g1('report/report.md', 468, 473), g1('report/report.md', 474, 484)],
    ),
    pos(
      'gold-doc-03',
      'config-architecture-docs',
      'run-or-config-guidance',
      'en',
      'paraphrase-no-identifier',
      'Which frameworks, schema library, environment loader, and test runner are listed in the project README technology stack?',
      [g1('README.md', 62, 71)],
    ),
    pos(
      'gold-doc-04',
      'config-architecture-docs',
      'run-or-config-guidance',
      'vi',
      'paraphrase-no-identifier',
      'Tài liệu thiết kế trình bày lớp phòng thủ kiểm tra quyền thanh toán và ba tiêu chí hoàn thành khách quan ra sao?',
      [g1('report/report.md', 274, 286), g1('report/report.md', 287, 298)],
    ),

    // 4. Lexical / BM25-heavy & File-purpose (3 cases: 2 EN / 1 VI)
    pos('gold-lex-01', 'lexical-bm25-file-purpose', 'run-or-config-guidance', 'en', 'identifier', 'Where in main.py does parse_args select react, plan_then_execute, or hybrid CLI patterns?', [
      g1('main.py', 70, 83),
    ]),
    pos(
      'gold-lex-02',
      'lexical-bm25-file-purpose',
      'exact-function-location',
      'vi',
      'paraphrase-no-identifier',
      'Hàm sinh mã đặt chỗ kèm hậu tố số và số ghế kết thúc bằng chữ A theo từng chuyến bay nằm ở đâu?',
      [g1('flight_agent/tools.py', 76, 79), g1('flight_agent/tools.py', 82, 85)],
    ),
    pos(
      'gold-lex-03',
      'lexical-bm25-file-purpose',
      'exact-function-location',
      'en',
      'identifier',
      'Where does summarize_runs aggregate error_recovery_rate, adaptability_rate, trace_clarity_rate, and debuggability_rate?',
      [g1('evaluation/evaluate.py', 535, 573)],
    ),

    // 5. Post-edit / Incremental refresh (2 cases: 1 EN / 1 VI)
    pos(
      'gold-edit-01',
      'post-edit-refresh',
      'post-edit-question',
      'en',
      'paraphrase-no-identifier',
      'After the configuration update, which immutable structure holds the API key, model name, and 30-second timeout field?',
      [g2('flight_agent/config.py', 11, 17)],
      true,
    ),
    pos(
      'gold-edit-02',
      'post-edit-refresh',
      'post-edit-question',
      'vi',
      'paraphrase-no-identifier',
      'Sau khi thêm chức năng hoàn tiền, những trường nào được trả về khi hủy vé đặt chỗ?',
      [g2('flight_agent/refund.py', 3, 5)],
      true,
    ),

    // 6. Unanswerable (4 cases: 2 VI / 2 EN; 2 confirmed-not-found + 2 out-of-scope-unanswerable)
    unans('gold-unans-01', 'confirmed-not-found', 'vi', 'identifier', 'Hàm calculate_loyalty_points được cài đặt ở đâu trong kho mã nguồn?', 'calculate_loyalty_points'),
    unans('gold-unans-02', 'confirmed-not-found', 'en', 'identifier', 'Where is export_invoice_pdf defined in the repository?', 'export_invoice_pdf'),
    unans(
      'gold-unans-03',
      'out-of-scope-unanswerable',
      'vi',
      'paraphrase-no-identifier',
      'Hệ thống tích hợp cổng thanh toán Stripe và lưu lịch sử giao dịch vào cơ sở dữ liệu PostgreSQL ở module nào?',
    ),
    unans('gold-unans-04', 'out-of-scope-unanswerable', 'en', 'paraphrase-no-identifier', 'How does the backend validate OAuth2 single sign-on sessions and expire Redis cache entries?'),
  ];

  const cases: readonly GoldenRetrievalCase[] = rawCases.map(item => {
    const publicInput = stripKeys(item, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack');
    return freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase(publicInput, GOLDEN_V1_INVENTORY_ID).caseDigest,
    });
  });

  const body: Omit<GoldenRetrievalInventory, 'inventoryDigest'> = {
    benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
    inventoryId: GOLDEN_V1_INVENTORY_ID,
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

export const createRetrievalDevelopmentInventory = createRetrievalGoldenInventory;

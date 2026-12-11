/** Pinned 36-case bilingual multi-band UC-02 retrieval benchmark inventory (V2). */
import { createQuestionRetrievalBenchmarkV2Corpora, stripKeys, type BenchmarkBandCorpusPair } from './recall-v2-corpus.ts';
import { projectRetrievalBenchmarkPublicCase } from './recall-validation.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, questionEvaluationDigest } from './types.ts';
import type { QuestionRetrievalBenchmarkCaseV2, QuestionRetrievalBenchmarkInventoryV2 } from './types.ts';

export const BENCHMARK_V2_INVENTORY_ID = 'uc02-retrieval-benchmark-v2';

interface BandQuestionSpecs {
  readonly bandPrefix: string;
  readonly intakePath: string;
  readonly checkPath: string;
  readonly storePath: string;
  readonly testPath: string;
  readonly docPath: string;
  readonly configLines: number;
  readonly latePath: string;
  readonly addedPath: string;
  readonly staticAbsentSymbol: string;
  readonly exact01Query: string;
  readonly exact02Query: string;
  readonly flow01Query: string;
  readonly flow02Query: string;
  readonly flow03Query: string;
  readonly config01Query: string;
  readonly config02Query: string;
  readonly postEdit01Query: string;
  readonly postEdit02Query: string;
  readonly postEdit03Query: string;
  readonly absent01Query: string;
  readonly absent02Query: string;
}

function buildBandCases(pair: BenchmarkBandCorpusPair, specs: BandQuestionSpecs): readonly Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'>[] {
  const { sizeBand, v1, v2, postEditSpec } = pair;
  const digestOf = (snapshot: typeof v1, path: string): string => {
    const file = snapshot.files.get(path);
    if (!file) throw new Error('Missing benchmark v2 path: ' + path);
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
  const id = (suffix: string) => `v2-${specs.bandPrefix}-${suffix}`;
  return [
    {
      caseId: id('exact-01'),
      family: 'exact-function-location',
      language: 'en',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.exact01Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.intakePath, 5, 8)],
    },
    {
      caseId: id('exact-02'),
      family: 'exact-function-location',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.exact02Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.checkPath, 3, 6)],
    },
    {
      caseId: id('flow-01'),
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.flow01Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.intakePath, 5, 8), v1Gold(specs.checkPath, 3, 6), v1Gold(specs.storePath, 4, 7)],
    },
    {
      caseId: id('flow-02'),
      family: 'cross-file-call-flow',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.flow02Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.intakePath, 5, 8), v1Gold(specs.storePath, 4, 7), v1Gold(specs.testPath, 4, 7)],
    },
    {
      caseId: id('flow-03'),
      family: 'cross-file-call-flow',
      language: 'en',
      sizeBand,
      required: false,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.flow03Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.checkPath, 3, 6, false), v1Gold(specs.storePath, 4, 7, false)],
    },
    {
      caseId: id('config-01'),
      family: 'run-or-config-guidance',
      language: 'en',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.config01Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold('pyproject.toml', 1, specs.configLines)],
    },
    {
      caseId: id('config-02'),
      family: 'run-or-config-guidance',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.config02Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      goldSpans: [v1Gold(specs.docPath, 1, 5)],
    },
    {
      caseId: id('post-edit-01'),
      family: 'post-edit-question',
      language: 'en',
      sizeBand,
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.postEdit01Query,
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold(specs.latePath, 181, 183)],
      postEdit: postEditSpec,
    },
    {
      caseId: id('post-edit-02'),
      family: 'post-edit-question',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.postEdit02Query,
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold(specs.latePath, 181, 183), v2Gold(specs.addedPath, 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: id('post-edit-03'),
      family: 'post-edit-question',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'paraphrase-no-identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.postEdit03Query,
      repositoryId: v2.repositoryId,
      revisionDigest: v2.revisionDigest,
      manifestDigest: v2.manifestDigest,
      goldSpans: [v2Gold(specs.addedPath, 3, 5)],
      postEdit: postEditSpec,
    },
    {
      caseId: id('absent-01'),
      family: 'absent-functionality',
      language: 'vi',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.absent01Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: specs.staticAbsentSymbol,
      absenceDisposition: 'confirmed-not-found',
      goldSpans: [],
    },
    {
      caseId: id('absent-02'),
      family: 'absent-functionality',
      language: 'en',
      sizeBand,
      required: true,
      queryStyle: 'identifier',
      corpusTrack: 'synthetic-gate',
      query: specs.absent02Query,
      repositoryId: v1.repositoryId,
      revisionDigest: v1.revisionDigest,
      manifestDigest: v1.manifestDigest,
      staticLookup: specs.staticAbsentSymbol,
      absenceDisposition: 'incomplete-must-not-say-not-found',
      goldSpans: [],
    },
  ];
}

const SMALL_SPECS: BandQuestionSpecs = {
  bandPrefix: 'sm',
  intakePath: 'src/pharmacy/intake.py',
  checkPath: 'src/pharmacy/formulary.py',
  storePath: 'src/pharmacy/dispensary.py',
  testPath: 'tests/test_pharmacy.py',
  docPath: 'docs/handbook.md',
  configLines: 9,
  latePath: 'src/pharmacy/fee_calculator.py',
  addedPath: 'src/pharmacy/recall_notice.py',
  staticAbsentSymbol: 'biometric_signer_token',
  exact01Query: 'What does register_prescription do?',
  exact02Query: 'Quy định kiểm tra liều lượng thuốc dương tính và đánh dấu hợp lệ được xử lý như thế nào?',
  flow01Query: 'Trace how register_prescription calls verify_formulary and allocate_batch.',
  flow02Query: 'Luồng từ register_prescription đến allocate_batch được kiểm tra trong test_register_prescription_allocates_batch ra sao?',
  flow03Query: 'How are invalid drug dosages rejected before a dispensary ticket is queued?',
  config01Query: 'Which Python version and testpaths settings are configured in pyproject.toml?',
  config02Query: 'Hướng dẫn kiến trúc tiếp nhận đơn thuốc và cách chạy bộ kiểm thử nằm ở tài liệu nào?',
  postEdit01Query: 'After the schedule update, how is the maximum patient copay discount capped?',
  postEdit02Query: 'Sau khi cập nhật, calculate_copay_discount và issue_lot_recall hoạt động ra sao?',
  postEdit03Query: 'Sau bản cập nhật mới, yêu cầu cách ly lô thuốc thu hồi được lập bản ghi như thế nào?',
  absent01Query: 'Hàm biometric_signer_token được định nghĩa ở đâu trong repo?',
  absent02Query: 'Is biometric_signer_token implemented anywhere when coverage is incomplete?',
};

const MEDIUM_SPECS: BandQuestionSpecs = {
  bandPrefix: 'md',
  intakePath: 'src/warehouse/receiving.py',
  checkPath: 'src/warehouse/thermal.py',
  storePath: 'src/warehouse/storage.py',
  testPath: 'tests/test_cold_chain.py',
  docPath: 'docs/operations.md',
  configLines: 8,
  latePath: 'src/warehouse/defrost_schedule.py',
  addedPath: 'src/warehouse/spoilage_alert.py',
  staticAbsentSymbol: 'blockchain_seal_audit',
  exact01Query: 'What does accept_pallet return?',
  exact02Query: 'Việc kiểm tra nhiệt độ tối đa tám độ C cho lô hàng lạnh được thực hiện thế nào?',
  flow01Query: 'Trace how accept_pallet connects inspect_thermal_log and assign_cold_bay.',
  flow02Query: 'Hàm test_accept_pallet_assigns_cold_bay kiểm thử luồng accept_pallet qua assign_cold_bay như thế nào?',
  flow03Query: 'Where are overheated shipments rejected before being assigned to a refrigerated bay ledger?',
  config01Query: 'Which Python version and coldchain markers are declared in pyproject.toml?',
  config02Query: 'Tài liệu vận hành kho lạnh và hướng dẫn chạy kiểm thử theo nhãn nằm ở đâu?',
  postEdit01Query: 'After the schedule update, what is the revised condenser defrost interval ceiling?',
  postEdit02Query: 'Sau khi cập nhật, defrost_interval_minutes và raise_spoilage_alert xử lý gì?',
  postEdit03Query: 'Sau khi sửa đổi, cảnh báo hư hỏng do vượt nhiệt độ kho lạnh tạo bản ghi gì?',
  absent01Query: 'Hàm blockchain_seal_audit được định nghĩa ở đâu trong repo?',
  absent02Query: 'Is blockchain_seal_audit implemented anywhere when coverage is incomplete?',
};

const LARGE_SPECS: BandQuestionSpecs = {
  bandPrefix: 'lg',
  intakePath: 'src/freight/booking.py',
  checkPath: 'src/freight/customs.py',
  storePath: 'src/freight/vessel.py',
  testPath: 'tests/test_freight.py',
  docPath: 'docs/customs_runbook.md',
  configLines: 8,
  latePath: 'src/freight/demurrage.py',
  addedPath: 'src/freight/embargo_hold.py',
  staticAbsentSymbol: 'satellite_ais_beacon',
  exact01Query: 'How does dispatch_container work?',
  exact02Query: 'Quy tắc chặn hàng nguy hiểm chưa khai báo giấy phép hải quan xử lý ra sao?',
  flow01Query: 'Trace how dispatch_container invokes screen_tariff_rules and reserve_vessel_slot.',
  flow02Query: 'Luồng dispatch_container tới reserve_vessel_slot được test_dispatch_container_reserves_berth kiểm chứng thế nào?',
  flow03Query: 'Where are unpermitted hazardous cargo shipments blocked before booking a ship berth?',
  config01Query: 'Which Python version and strict markers addopts are defined in pyproject.toml?',
  config02Query: 'Sổ tay quy trình thông quan container và cách chạy kiểm thử hệ thống viết ở đâu?',
  postEdit01Query: 'After the tariff adjustment, how many free container port storage grace hours remain?',
  postEdit02Query: 'Sau khi cập nhật, demurrage_grace_hours và apply_embargo_hold trả về kết quả gì?',
  postEdit03Query: 'Sau bản cập nhật, lệnh giữ container bị cấm vận tại cảng được tạo như thế nào?',
  absent01Query: 'Hàm satellite_ais_beacon được định nghĩa ở đâu trong repo?',
  absent02Query: 'Is satellite_ais_beacon implemented anywhere when coverage is incomplete?',
};

/** Creates the pinned 36-case multi-band Benchmark V2 inventory. */
export function createQuestionRetrievalBenchmarkV2Inventory(embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number }): QuestionRetrievalBenchmarkInventoryV2 {
  const corpora = createQuestionRetrievalBenchmarkV2Corpora();
  const rawCases: readonly Omit<QuestionRetrievalBenchmarkCaseV2, 'caseDigest'>[] = [
    ...buildBandCases(corpora.small, SMALL_SPECS),
    ...buildBandCases(corpora.medium, MEDIUM_SPECS),
    ...buildBandCases(corpora.large, LARGE_SPECS),
  ];
  const cases: readonly QuestionRetrievalBenchmarkCaseV2[] = rawCases.map(item =>
    freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase(stripKeys(item, 'queryStyle', 'corpusTrack'), BENCHMARK_V2_INVENTORY_ID).caseDigest,
    }),
  );
  const body: Omit<QuestionRetrievalBenchmarkInventoryV2, 'inventoryDigest'> = {
    benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
    inventoryId: BENCHMARK_V2_INVENTORY_ID,
    corpusTrack: 'synthetic-gate',
    embeddingProfileId: embeddingProfile.id,
    embeddingDimension: embeddingProfile.dimension,
    embeddingMaxTokens: embeddingProfile.maxTokens,
    cases,
  };
  return freezeQuestionEvaluation({ ...body, inventoryDigest: questionEvaluationDigest(body) });
}

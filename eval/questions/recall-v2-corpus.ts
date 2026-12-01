/** Deterministic three-band (1k/10k/30k LOC) Python corpora for Benchmark V2. */
import type { QuestionIndexedFileTypeV1 } from '../../src/contracts/questions/contracts.ts';
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../src/foundation/question-repository-primitives.ts';
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationSizeBand, QuestionRetrievalPostEditSpecV1 } from './types.ts';

export interface BenchmarkBandCorpusPair {
  readonly sizeBand: QuestionEvaluationSizeBand;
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

export type CorpusEntry = readonly [string, string, QuestionIndexedFileTypeV1];

const srcLines = (lines: readonly string[]): string => lines.join('\n') + '\n';

const TOPICS = [
  'telemetry',
  'reconcile',
  'quotas',
  'throttling',
  'settlement',
  'archival',
  'journaling',
  'webhooks',
  'partitioning',
  'checkpointing',
  'compaction',
  'calibration',
  'dispatch',
  'routing',
  'manifest',
  'scheduling',
  'auditing',
  'backpressure',
  'heartbeat',
  'failover',
  'indexing',
  'snapshots',
  'metering',
  'retention',
] as const;

const REGIONS = ['north', 'central', 'south', 'harbor', 'highland', 'delta', 'coastal', 'metro'] as const;

function countSnapshotLines(snapshot: RetrievalBenchmarkCorpusSnapshot): number {
  let lines = 0;
  for (const file of snapshot.files.values()) {
    lines += file.content.trimEnd().split('\n').length;
  }
  return lines;
}

export function buildNamedCorpusSnapshot(repositoryId: string, entries: readonly CorpusEntry[]): RetrievalBenchmarkCorpusSnapshot {
  const sorted = [...entries].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const files = new Map(sorted.map(([path, content, fileType]) => [path, Object.freeze({ originalByteDigest: computeFileDigest(content), content, fileType })]));
  const manifest = sorted.map(([path, content]) => ({ path, originalByteDigest: computeFileDigest(content) }));
  const manifestDigest = computeSourceManifestDigest(manifest);
  const revisionDigest = questionEvaluationDigest({ repositoryId, manifest });
  return Object.freeze({ repositoryId, revisionDigest, manifestDigest, files });
}

export function stripKeys<T extends object, K extends keyof T>(record: T, ...keys: readonly K[]): Omit<T, K> {
  const excluded = new Set<string>(keys as readonly string[]);
  return Object.fromEntries(Object.entries(record).filter(([key]) => !excluded.has(key))) as Omit<T, K>;
}

function buildFillerModule(pkg: string, moduleIndex: number, functionsPerFile: number, bodySteps: number): CorpusEntry {
  const topic = TOPICS[moduleIndex % TOPICS.length] ?? 'telemetry';
  const region = REGIONS[(moduleIndex * 3) % REGIONS.length] ?? 'north';
  const path = `src/${pkg}/support/${topic}_${String(moduleIndex + 1).padStart(3, '0')}.py`;
  const lines: string[] = [`"""Background ${topic} processor for ${region} sector #${moduleIndex + 1}."""`, ''];
  for (let fn = 0; fn < functionsPerFile; fn++) {
    const fnName = `compute_${topic}_${region}_${moduleIndex + 1}_${fn + 1}`;
    lines.push(
      `def ${fnName}(items: list[dict], baseline: int = ${(moduleIndex % 9) + 1}) -> dict:`,
      `    """Aggregate ${topic} metrics for ${region} unit ${fn + 1} with bounded threshold."""`,
      '    total = 0',
      '    flagged = 0',
      '    for entry in items:',
      '        weight = int(entry.get("weight", 1))',
    );
    for (let s = 0; s < bodySteps; s++) {
      lines.push(`        delta = weight + baseline + ${s + 2}`, `        total += delta`, `        if total > ${40 + s * 5 + ((fn + s) % 9)}:`, `            flagged += 1`);
    }
    lines.push(`    return {"unit": "${fnName}", "total": total, "flagged": flagged}`, '');
  }
  return [path, srcLines(lines), 'python-source'];
}

interface BandTemplateConfig {
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly pkg: string;
  readonly coreShared: readonly CorpusEntry[];
  readonly lateV1: readonly [string, string];
  readonly lateV2: readonly [string, string];
  readonly legacyPath: string;
  readonly legacyContent: string;
  readonly addedPath: string;
  readonly addedContent: string;
  readonly fillerModules: number;
  readonly fillerFunctionsPerFile: number;
  readonly fillerBodySteps: number;
}

function buildBand(config: BandTemplateConfig): BenchmarkBandCorpusPair {
  const repositoryId = `bench-v2-${config.sizeBand}`;
  const fillers: CorpusEntry[] = [];
  for (let i = 0; i < config.fillerModules; i++) {
    fillers.push(buildFillerModule(config.pkg, i, config.fillerFunctionsPerFile, config.fillerBodySteps));
  }
  const shared: readonly CorpusEntry[] = [...config.coreShared, ...fillers];
  const v1 = buildNamedCorpusSnapshot(repositoryId, [...shared, [config.lateV1[0], config.lateV1[1], 'python-source'], [config.legacyPath, config.legacyContent, 'python-source']]);
  const v2 = buildNamedCorpusSnapshot(repositoryId, [...shared, [config.lateV2[0], config.lateV2[1], 'python-source'], [config.addedPath, config.addedContent, 'python-source']]);
  const postEditSpec: QuestionRetrievalPostEditSpecV1 = {
    previousRevisionDigest: v1.revisionDigest,
    expectedUnchangedPaths: shared.map(([path]) => path).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedChangedPaths: [config.lateV2[0], config.addedPath].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    expectedDeletedPaths: [config.legacyPath],
  };
  return freezeQuestionEvaluation({
    sizeBand: config.sizeBand,
    v1,
    v2,
    postEditSpec,
    stats: {
      v1Files: v1.files.size,
      v1Lines: countSnapshotLines(v1),
      v2Files: v2.files.size,
      v2Lines: countSnapshotLines(v2),
    },
  });
}

function smallConfig(): BandTemplateConfig {
  const latePrefix = Array.from({ length: 180 }, (_, idx) => `# Formulary tier schedule row ${String(idx + 1).padStart(3, '0')}.`);
  return {
    sizeBand: 'small',
    pkg: 'pharmacy',
    coreShared: [
      [
        'src/pharmacy/intake.py',
        srcLines([
          '"""Public prescription intake workflow."""',
          'from pharmacy.dispensary import allocate_batch',
          'from pharmacy.formulary import verify_formulary',
          '',
          'def register_prescription(payload: dict) -> str:',
          '    """Validate drug eligibility, then allocate a dispensary batch code."""',
          '    checked = verify_formulary(payload)',
          '    return allocate_batch(checked)',
        ]),
        'python-source',
      ],
      [
        'src/pharmacy/formulary.py',
        srcLines([
          '"""Formulary safety and positive-dose rules."""',
          '',
          'def verify_formulary(payload: dict) -> dict:',
          '    if int(payload.get("milligrams", 0)) <= 0:',
          '        raise ValueError("prescription dosage must be positive")',
          '    return {**payload, "verified": True}',
        ]),
        'python-source',
      ],
      [
        'src/pharmacy/dispensary.py',
        srcLines([
          '"""Dispensary batch allocation queue."""',
          'DISPENSE_QUEUE: list[dict] = []',
          '',
          'def allocate_batch(prescription: dict) -> str:',
          '    ticket = f"RX-{len(DISPENSE_QUEUE) + 1:04d}"',
          '    DISPENSE_QUEUE.append({"ticket": ticket, **prescription})',
          '    return ticket',
        ]),
        'python-source',
      ],
      [
        'tests/test_pharmacy.py',
        srcLines([
          'from pharmacy.intake import register_prescription',
          'from pharmacy.dispensary import DISPENSE_QUEUE',
          '',
          'def test_register_prescription_allocates_batch():',
          '    code = register_prescription({"drug": "amoxicillin", "milligrams": 250})',
          '    assert code == DISPENSE_QUEUE[-1]["ticket"]',
          '    assert DISPENSE_QUEUE[-1]["verified"] is True',
        ]),
        'python-test',
      ],
      [
        'docs/handbook.md',
        srcLines([
          '# Pharmacy Intake Architecture',
          '',
          '`register_prescription` validates incoming dosage via `verify_formulary` before queueing in `allocate_batch`.',
          'Dispensary tickets begin with `RX-` and append to `DISPENSE_QUEUE`.',
          'Execute tests with `pytest -q` using `testpaths = ["tests"]` and `pythonpath = ["src"]` in `pyproject.toml`.',
        ]),
        'documentation',
      ],
      [
        'pyproject.toml',
        srcLines([
          '[project]',
          'name = "pharmacy-intake-target"',
          'version = "0.1.0"',
          'requires-python = ">=3.11"',
          '',
          '[tool.pytest.ini_options]',
          'testpaths = ["tests"]',
          'pythonpath = ["src"]',
          'addopts = "-q"',
        ]),
        'configuration',
      ],
    ],
    lateV1: [
      'src/pharmacy/fee_calculator.py',
      srcLines([...latePrefix, 'def calculate_copay_discount(tier: int) -> int:', '    """Return patient copay discount percentage capped at ten percent."""', '    return min(10, max(0, tier * 2))']),
    ],
    lateV2: [
      'src/pharmacy/fee_calculator.py',
      srcLines([
        ...latePrefix,
        'def calculate_copay_discount(tier: int) -> int:',
        '    """Return updated patient copay discount percentage capped at fifteen percent."""',
        '    return min(15, max(0, tier * 3))',
      ]),
    ],
    legacyPath: 'src/pharmacy/legacy_fax.py',
    legacyContent: srcLines(['"""Removed paper fax helper."""', 'def send_legacy_fax(number: str) -> bool:', '    return False']),
    addedPath: 'src/pharmacy/recall_notice.py',
    addedContent: srcLines([
      '"""Manufacturer lot recall quarantine handler."""',
      '',
      'def issue_lot_recall(lot_code: str, severity: str) -> dict:',
      '    """Create an urgent lot recall quarantine notice record."""',
      '    return {"lot": lot_code, "severity": severity, "quarantined": True}',
    ]),
    fillerModules: 10,
    fillerFunctionsPerFile: 2,
    fillerBodySteps: 8,
  };
}

function mediumConfig(): BandTemplateConfig {
  const latePrefix = Array.from({ length: 180 }, (_, idx) => `# Cold storage zone threshold row ${String(idx + 1).padStart(3, '0')}.`);
  return {
    sizeBand: 'medium',
    pkg: 'warehouse',
    coreShared: [
      [
        'src/warehouse/receiving.py',
        srcLines([
          '"""Cold-chain dock pallet receiving coordinator."""',
          'from warehouse.thermal import inspect_thermal_log',
          'from warehouse.storage import assign_cold_bay',
          '',
          'def accept_pallet(manifest: dict) -> str:',
          '    """Check temperature telemetry, then reserve a cold bay identifier."""',
          '    cleared = inspect_thermal_log(manifest)',
          '    return assign_cold_bay(cleared)',
        ]),
        'python-source',
      ],
      [
        'src/warehouse/thermal.py',
        srcLines([
          '"""Thermal excursion checks for chilled shipments."""',
          '',
          'def inspect_thermal_log(manifest: dict) -> dict:',
          '    if float(manifest.get("peak_celsius", 99.0)) > 8.0:',
          '        raise ValueError("cold-chain thermal excursion exceeded eight degrees")',
          '    return {**manifest, "chilled_ok": True}',
        ]),
        'python-source',
      ],
      [
        'src/warehouse/storage.py',
        srcLines([
          '"""Refrigerated bay ledger management."""',
          'BAY_LEDGER: list[dict] = []',
          '',
          'def assign_cold_bay(pallet: dict) -> str:',
          '    bay_code = f"BAY-{len(BAY_LEDGER) + 1:03d}"',
          '    BAY_LEDGER.append({"bay_code": bay_code, **pallet})',
          '    return bay_code',
        ]),
        'python-source',
      ],
      [
        'tests/test_cold_chain.py',
        srcLines([
          'from warehouse.receiving import accept_pallet',
          'from warehouse.storage import BAY_LEDGER',
          '',
          'def test_accept_pallet_assigns_cold_bay():',
          '    bay = accept_pallet({"sku": "VAX-9", "peak_celsius": 4.2})',
          '    assert bay == BAY_LEDGER[-1]["bay_code"]',
          '    assert BAY_LEDGER[-1]["chilled_ok"] is True',
        ]),
        'python-test',
      ],
      [
        'docs/operations.md',
        srcLines([
          '# Cold-Chain Warehouse Runbook',
          '',
          '`accept_pallet` verifies `inspect_thermal_log` below 8C before storing in `assign_cold_bay`.',
          'Accepted pallets receive a `BAY-` slot recorded inside `BAY_LEDGER`.',
          'Run verification via `pytest -m coldchain` with markers configured in `pyproject.toml`.',
        ]),
        'documentation',
      ],
      [
        'pyproject.toml',
        srcLines([
          '[project]',
          'name = "cold-chain-warehouse"',
          'version = "0.2.0"',
          'requires-python = ">=3.12"',
          '',
          '[tool.pytest.ini_options]',
          'testpaths = ["tests"]',
          'markers = ["coldchain: chilled dock verification suite"]',
        ]),
        'configuration',
      ],
    ],
    lateV1: [
      'src/warehouse/defrost_schedule.py',
      srcLines([
        ...latePrefix,
        'def defrost_interval_minutes(zone: int) -> int:',
        '    """Return condenser defrost interval capped at forty-five minutes."""',
        '    return min(45, max(15, zone * 15))',
      ]),
    ],
    lateV2: [
      'src/warehouse/defrost_schedule.py',
      srcLines([
        ...latePrefix,
        'def defrost_interval_minutes(zone: int) -> int:',
        '    """Return updated condenser defrost interval capped at thirty minutes."""',
        '    return min(30, max(10, zone * 10))',
      ]),
    ],
    legacyPath: 'src/warehouse/paper_manifest.py',
    legacyContent: srcLines(['"""Deprecated paper clipboard intake."""', 'def print_paper_slip() -> str:', '    return "deprecated"']),
    addedPath: 'src/warehouse/spoilage_alert.py',
    addedContent: srcLines([
      '"""Cold-bay spoilage excursion alerting."""',
      '',
      'def raise_spoilage_alert(bay_id: str, temp_c: float) -> dict:',
      '    """Create an immediate spoilage containment alert for an overheated bay."""',
      '    return {"bay_id": bay_id, "temp_c": temp_c, "blocked": True}',
    ]),
    fillerModules: 38,
    fillerFunctionsPerFile: 6,
    fillerBodySteps: 9,
  };
}

function largeConfig(): BandTemplateConfig {
  const latePrefix = Array.from({ length: 180 }, (_, idx) => `# Port berth tariff schedule line ${String(idx + 1).padStart(3, '0')}.`);
  return {
    sizeBand: 'large',
    pkg: 'freight',
    coreShared: [
      [
        'src/freight/booking.py',
        srcLines([
          '"""Intermodal ocean container dispatch coordinator."""',
          'from freight.customs import screen_tariff_rules',
          'from freight.vessel import reserve_vessel_slot',
          '',
          'def dispatch_container(bill: dict) -> str:',
          '    """Screen customs compliance, then allocate a berth manifest code."""',
          '    cleared = screen_tariff_rules(bill)',
          '    return reserve_vessel_slot(cleared)',
        ]),
        'python-source',
      ],
      [
        'src/freight/customs.py',
        srcLines([
          '"""Customs tariff and hazardous cargo gate."""',
          '',
          'def screen_tariff_rules(bill: dict) -> dict:',
          '    if bill.get("hazmat") and not bill.get("permit_code"):',
          '        raise ValueError("undeclared hazardous freight requires customs permit")',
          '    return {**bill, "customs_cleared": True}',
        ]),
        'python-source',
      ],
      [
        'src/freight/vessel.py',
        srcLines([
          '"""Vessel berth slot manifest."""',
          'VESSEL_MANIFEST: list[dict] = []',
          '',
          'def reserve_vessel_slot(cleared_bill: dict) -> str:',
          '    berth_id = f"BERTH-{len(VESSEL_MANIFEST) + 1:05d}"',
          '    VESSEL_MANIFEST.append({"berth_id": berth_id, **cleared_bill})',
          '    return berth_id',
        ]),
        'python-source',
      ],
      [
        'tests/test_freight.py',
        srcLines([
          'from freight.booking import dispatch_container',
          'from freight.vessel import VESSEL_MANIFEST',
          '',
          'def test_dispatch_container_reserves_berth():',
          '    berth = dispatch_container({"container": "MSCU-1", "hazmat": False})',
          '    assert berth == VESSEL_MANIFEST[-1]["berth_id"]',
          '    assert VESSEL_MANIFEST[-1]["customs_cleared"] is True',
        ]),
        'python-test',
      ],
      [
        'docs/customs_runbook.md',
        srcLines([
          '# Intermodal Customs & Vessel Dispatch',
          '',
          '`dispatch_container` screens cargo through `screen_tariff_rules` and reserves space via `reserve_vessel_slot`.',
          'Reserved containers append a `BERTH-` record to `VESSEL_MANIFEST`.',
          'Execute CI checks with `pytest --strict-markers` per `pyproject.toml`.',
        ]),
        'documentation',
      ],
      [
        'pyproject.toml',
        srcLines([
          '[project]',
          'name = "intermodal-freight-hub"',
          'version = "1.0.0"',
          'requires-python = ">=3.12"',
          '',
          '[tool.pytest.ini_options]',
          'testpaths = ["tests"]',
          'addopts = "--strict-markers"',
        ]),
        'configuration',
      ],
    ],
    lateV1: [
      'src/freight/demurrage.py',
      srcLines([
        ...latePrefix,
        'def demurrage_grace_hours(port_tier: int) -> int:',
        '    """Return container port demurrage free hours capped at forty-eight hours."""',
        '    return min(48, max(12, port_tier * 12))',
      ]),
    ],
    lateV2: [
      'src/freight/demurrage.py',
      srcLines([
        ...latePrefix,
        'def demurrage_grace_hours(port_tier: int) -> int:',
        '    """Return tightened demurrage free window capped at twenty-four hours."""',
        '    return min(24, max(6, port_tier * 6))',
      ]),
    ],
    legacyPath: 'src/freight/telex_release.py',
    legacyContent: srcLines(['"""Obsolete telex cargo release stub."""', 'def issue_telex() -> str:', '    return "obsolete"']),
    addedPath: 'src/freight/embargo_hold.py',
    addedContent: srcLines([
      '"""Port authority embargo detention handler."""',
      '',
      'def apply_embargo_hold(container_id: str, authority: str) -> dict:',
      '    """Freeze outbound container dispatch under a port embargo notice."""',
      '    return {"container_id": container_id, "authority": authority, "frozen": True}',
    ]),
    fillerModules: 124,
    fillerFunctionsPerFile: 6,
    fillerBodySteps: 8,
  };
}

/** Creates deterministic small (~1k), medium (~10k) and large (~30k) Python benchmark corpora. */
export function createQuestionRetrievalBenchmarkV2Corpora(): Readonly<Record<QuestionEvaluationSizeBand, BenchmarkBandCorpusPair>> {
  return freezeQuestionEvaluation({
    small: buildBand(smallConfig()),
    medium: buildBand(mediumConfig()),
    large: buildBand(largeConfig()),
  });
}

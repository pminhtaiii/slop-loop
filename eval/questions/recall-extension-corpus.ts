/** Deterministic synthetic corpus for the 18-case Hybrid + BM25 + Markdown Extension suite. */
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { buildNamedCorpusSnapshot, type CorpusEntry } from './recall-v2-corpus.ts';
import { freezeQuestionEvaluation } from './types.ts';

const lines = (rows: readonly string[]): string => rows.join('\n') + '\n';

const DOC_LINES: readonly string[] = [
  '# Gateway Runtime Architecture',
  '',
  'Overview of the edge routing gateway, lease coordination, and graceful drain lifecycle.',
  '',
  '```python',
  '# Internal example showing fenced hashes must not split Markdown sections',
  'def healthcheck():',
  '    # returns readiness banner',
  '    return {"status": "ready"}',
  '```',
  '',
  '## Circuit Breaker Tuning',
  '',
  'The upstream circuit breaker transitions to open state after five consecutive 5xx failures',
  'within a sliding sixty-second error window.',
  'Half-open probing limits concurrency to three synthetic health probes before restoring',
  'full traffic weight to the recovered backend pool.',
  '',
  '## TLS Certificate Rotation',
  '',
  'Ingress workers reload X.509 leaf certificates atomically upon receiving SIGHUP without',
  'dropping active HTTP/2 streams.',
  'OCSP stapling assertions refresh every twelve hours and alert operators twenty-four hours',
  'before leaf certificate expiry.',
  '',
  '## Graceful Drain Procedure',
  '',
  'During rolling restarts, the listener marks readiness false immediately while retaining a',
  'forty-five-second drain grace window for in-flight RPCs.',
  'New HTTP Keep-Alive connections are rejected with Connection: close during shutdown.',
  '',
  '## Quota Enforcement',
  '',
  'Per-tenant request limits are enforced via a sliding-window token bucket synchronized across',
  'gateway shards every two seconds.',
];

function buildFillerEntry(index: number): CorpusEntry {
  const path = `src/gateway/support/worker_${String(index + 1).padStart(2, '0')}.py`;
  const rows: string[] = [`"""Background gateway telemetry helper #${index + 1}."""`, ''];
  for (let fn = 0; fn < 3; fn++) {
    const fnName = `collect_shard_metric_${index + 1}_${fn + 1}`;
    rows.push(
      `def ${fnName}(samples: list[int], offset: int = ${index + fn + 1}) -> int:`,
      `    """Sum shard metric samples for channel ${index + 1}-${fn + 1}."""`,
      '    total = 0',
      '    for value in samples:',
      '        total += value + offset',
      '        if total > 500:',
      '            total -= 5',
      '    return total',
      '',
    );
  }
  return [path, lines(rows), 'python-source'];
}

export interface ExtensionCorpusSnapshotPair {
  readonly synthetic: RetrievalBenchmarkCorpusSnapshot;
  readonly docRanges: {
    readonly circuitBreaker: readonly [number, number];
    readonly tlsRotation: readonly [number, number];
    readonly gracefulDrain: readonly [number, number];
  };
}

/** Builds the deterministic synthetic repository used by UC-02 Retrieval Extension V2.1. */
export function createRetrievalExtensionSyntheticCorpus(): ExtensionCorpusSnapshotPair {
  const coreEntries: CorpusEntry[] = [
    [
      'src/gateway/alpha_worker.py',
      lines([
        '"""Background worker session helper (lexicographically earlier name collision target)."""',
        '',
        'def create_session(tenant: str, shard: int = 0) -> dict:',
        '    """Allocate a worker-local cache slot tied to an integer shard index."""',
        '    return {"worker_shard": shard, "tenant": tenant, "role": "background"}',
      ]),
      'python-source',
    ],
    [
      'src/gateway/entrypoint.py',
      lines([
        '"""Public HTTP gateway session initializer."""',
        '',
        'def create_session(tenant: str, ttl_seconds: int = 300) -> dict:',
        '    """Issue a signed gateway session descriptor with TTL expiry and trace nonce."""',
        '    nonce = f"gw-{tenant[:8]}-{ttl_seconds}"',
        '    return {"tenant": tenant, "ttl_seconds": ttl_seconds, "nonce": nonce, "role": "gateway"}',
      ]),
      'python-source',
    ],
    [
      'src/gateway/router.py',
      lines([
        '"""Dynamic ingress route table, canary weight dispatcher, and sticky tenant affinity coordinator."""',
        '',
        'DEFAULT_CANARY_PERCENT = 10',
        '',
        'def resolve_route_target(tenant: str, region: str) -> dict:',
        '    """Select primary cluster endpoint and sticky affinity header for incoming tenant requests."""',
        '    return {"tenant": tenant, "region": region, "canary_percent": DEFAULT_CANARY_PERCENT}',
      ]),
      'python-source',
    ],
    [
      'src/gateway/lease.py',
      lines([
        '"""Distributed shard ownership lease acquisition and monotonic fencing."""',
        '',
        'class LeaseConflictError(RuntimeError):',
        '    """Raised when an expired lease loses quorum ownership."""',
        '',
        'def acquire_shard_lease(holder: str, epoch: int) -> dict:',
        '    """Increment monotonic fencing_epoch counter or fail with 409 LeaseConflict."""',
        '    if epoch < 1:',
        '        raise LeaseConflictError("409 LeaseConflict quorum_lease_expired")',
        '    next_epoch = epoch + 1',
        '    return {"holder": holder, "fencing_epoch": next_epoch, "status": "held"}',
      ]),
      'python-source',
    ],
    [
      'src/gateway/backoff.py',
      lines([
        '"""Rate-limit retry scheduler for throttled upstream responses."""',
        '',
        'MAX_BACKOFF_MS = 16000',
        '',
        'def next_retry_delay_ms(status_code: int, attempt: int) -> int:',
        '    """Compute bounded exponential retry delay when receiving 429 Too Many Requests."""',
        '    if status_code != 429:',
        '        return 0',
        '    delay = min(MAX_BACKOFF_MS, 250 * (2 ** max(0, attempt)))',
        '    return delay',
      ]),
      'python-source',
    ],
    [
      'pyproject.toml',
      lines([
        '[project]',
        'name = "edge-gateway-service"',
        'version = "1.2.0"',
        'requires-python = ">=3.12"',
        '',
        '[tool.pytest.ini_options]',
        'testpaths = ["tests"]',
        'addopts = "--strict-markers"',
      ]),
      'configuration',
    ],
    ['docs/architecture_guide.md', lines(DOC_LINES), 'documentation'],
  ];

  const fillers = Array.from({ length: 18 }, (_, i) => buildFillerEntry(i));
  const synthetic = buildNamedCorpusSnapshot('bench-ext-v2-1', [...coreEntries, ...fillers]);

  const findHeadingLine = (heading: string): number => {
    const idx = DOC_LINES.indexOf(heading);
    if (idx < 0) throw new Error('Missing doc heading: ' + heading);
    return idx + 1;
  };
  return freezeQuestionEvaluation({
    synthetic,
    docRanges: {
      circuitBreaker: [findHeadingLine('## Circuit Breaker Tuning'), findHeadingLine('## TLS Certificate Rotation') - 1],
      tlsRotation: [findHeadingLine('## TLS Certificate Rotation'), findHeadingLine('## Graceful Drain Procedure') - 1],
      gracefulDrain: [findHeadingLine('## Graceful Drain Procedure'), findHeadingLine('## Quota Enforcement') - 1],
    },
  });
}

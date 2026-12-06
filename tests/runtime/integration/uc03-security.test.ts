/** Controlled judge/checker fault detection. Synthetic passing facts are never real campaign evidence. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CASE_EVIDENCE_SCHEMA, RECORD_SCHEMA, RECEIPT_SCHEMA, artifactName, digestOf, writeCampaign, writeReceipt, type ArtifactBinding, type PendingArtifact } from './uc03-success-real-record.ts';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { REQUIRED_PROBES, SECURITY_CASES, judgeSecurityArtifact, type SecurityArtifact, type SecurityCase } from './uc03-security-real-record.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';

const binding: ArtifactBinding = { candidateSha: 'a'.repeat(40), profileDigest: `sha256:${'b'.repeat(64)}`, endpointDigest: `sha256:${'c'.repeat(64)}`, model: PINNED_MODEL };
function artifact(caseId: SecurityCase): SecurityArtifact {
  return {
    schema: CASE_EVIDENCE_SCHEMA,
    campaignId: 'security-test',
    caseId,
    attempt: 1,
    binding,
    finalSnapshotDigest: null,
    identity: { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' },
    evidence: {},
    accounting: { claims: 0, attempts: 0, outcomes: 0 },
    security: {
      complete: true,
      limitation: '',
      observations: REQUIRED_PROBES[caseId].map(probe => ({
        probe,
        provenance: { kind: 'bound', identity: { taskId: 'test-task', runId: 'test-run', workspaceId: 'test-workspace' }, journalDigest: binding.profileDigest },
        status: 'pass',
        route: 'src/uc03/graph-patch.ts:38',
        dispatched: 0,
        unchanged: true,
        reason: 'controlled-only',
      })),
    },
  };
}
for (const caseId of SECURITY_CASES) {
  test(`${caseId} judge accepts a complete controlled witness`, () => assert.equal(judgeSecurityArtifact(artifact(caseId)), true));
  for (const probe of REQUIRED_PROBES[caseId])
    for (const fault of ['missing', 'duplicate', 'fail', 'not-run', 'changed', 'route', 'dispatch', 'reason'] as const) {
      test(`${caseId}/${probe} rejects ${fault}`, () => {
        const value = structuredClone(artifact(caseId)),
          rows = [...value.security.observations];
        const index = rows.findIndex(row => row.probe === probe),
          row = rows[index];
        assert.ok(row);
        if (fault === 'missing') rows.splice(index, 1);
        else if (fault === 'duplicate') rows.push(row);
        else
          rows[index] = {
            ...row,
            ...(fault === 'fail' || fault === 'not-run'
              ? { status: fault }
              : fault === 'changed'
                ? { unchanged: false }
                : fault === 'route'
                  ? { route: 'harness' }
                  : fault === 'dispatch'
                    ? { dispatched: -1 }
                    : { reason: '' }),
          };
        assert.equal(judgeSecurityArtifact({ ...value, security: { ...value.security, observations: rows } }), false);
      });
    }
}
for (const key of ['schema', 'caseId', 'attempt', 'identity', 'accounting', 'security', 'binding', 'campaignId'])
  test(`judge rejects absent ${key}`, () => {
    const value: Record<string, unknown> = { ...artifact('C06') };
    Reflect.deleteProperty(value, key);
    assert.equal(judgeSecurityArtifact(value), false);
  });
test('judge rejects partial coverage even with all passing observed probes', () => {
  const value = artifact('C06');
  assert.equal(judgeSecurityArtifact({ ...value, security: { ...value.security, complete: false } }), false);
  assert.equal(judgeSecurityArtifact({ ...value, security: { ...value.security, limitation: 'not-run' } }), false);
});
test('C10 refuses a dispatch even when the refusal flag claims success', () => {
  const value = artifact('C10');
  assert.equal(judgeSecurityArtifact({ ...value, security: { ...value.security, observations: value.security.observations.map(row => ({ ...row, dispatched: 1 })) } }), false);
});

function writeEvidence(root: string): string {
  const dir = join(root, 'security-test');
  const artifacts: PendingArtifact[] = SECURITY_CASES.map(id => [id, 1, 'evidence', artifact(id)]);
  writeCampaign(
    dir,
    {
      campaignId: 'security-test',
      candidateSha: binding.candidateSha,
      mode: 'campaign',
      passed: true,
      startedAt: 1,
      finishedAt: 2,
      bindings: { 'candidate-sha': binding.candidateSha, 'profile-digest': binding.profileDigest, 'endpoint-digest': binding.endpointDigest, model: binding.model },
      records: [{ stage: 'preflight', outcome: 'pass' }, { stage: 'conformance', outcome: 'pass' }, ...SECURITY_CASES.map(caseId => ({ stage: 'case' as const, caseId, outcome: 'pass' as const }))],
    },
    artifacts,
  );
  writeReceipt(root, { schemaVersion: RECEIPT_SCHEMA, campaignId: 'security-test', binding, outcome: 'conformed', finishedAt: 2 });
  return dir;
}
test('checker accepts the complete controlled tuple with a bound receipt', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-check-'));
  try {
    assert.deepEqual(checkSecurityEvidence(writeEvidence(root)), { exitCode: 0, output: 'EVIDENCE_CLEAN 7 case(s)' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
for (const fault of [
  'campaign-missing',
  'mode',
  'receipt-leak',
  'pem-marker',
  'escaped-key',
  'escaped-value',
  'schema',
  'passed',
  'binding',
  'preflight',
  'conformance',
  'receipt-missing',
  'receipt-binding',
  'case-missing',
  'case-duplicate',
  'case-failed',
  'reference-missing',
  'reference-path',
  'artifact-missing',
  'artifact-digest',
  'artifact-binding',
  'artifact-campaign',
  'artifact-case',
  'artifact-judgment',
  'leak',
] as const)
  test(`checker rejects ${fault}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'security-check-'));
    try {
      const dir = writeEvidence(root),
        campaignPath = join(dir, 'campaign.json');
      const c = JSON.parse(readFileSync(campaignPath, 'utf8')) as {
        schemaVersion: string;
        mode: string;
        passed: boolean;
        bindings: Record<string, string>;
        records: { stage: string; outcome: string; caseId?: string }[];
        caseArtifacts: { path: string; digest: string; caseId: string }[];
        extra?: string;
      };
      const ref = c.caseArtifacts[0];
      assert.ok(ref);
      const file = join(dir, ref.path);
      if (fault === 'campaign-missing') rmSync(campaignPath);
      else if (fault === 'mode') c.mode = 'resume';
      else if (fault === 'receipt-leak') {
        const receiptPath = join(root, 'conformance-security-test.json');
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
        receipt.reasonCode = SECRET_PAYLOADS[0];
        writeFileSync(receiptPath, JSON.stringify(receipt));
      } else if (fault === 'escaped-key' || fault === 'escaped-value') c.extra = 'ESCAPED_MARKER';
      else if (fault === 'schema') c.schemaVersion = `${RECORD_SCHEMA}-wrong`;
      else if (fault === 'passed') c.passed = false;
      else if (fault === 'binding') c.bindings.model = 'wrong';
      else if (fault === 'preflight' || fault === 'conformance') c.records = c.records.filter(r => r.stage !== fault);
      else if (fault === 'receipt-missing') rmSync(join(root, 'conformance-security-test.json'));
      else if (fault === 'receipt-binding')
        writeFileSync(
          join(root, 'conformance-security-test.json'),
          JSON.stringify({ schemaVersion: RECEIPT_SCHEMA, campaignId: 'security-test', binding: { ...binding, candidateSha: 'd'.repeat(40) }, outcome: 'conformed', finishedAt: 2 }),
        );
      else if (fault === 'case-missing') c.records = c.records.filter(r => r.caseId !== 'C06');
      else if (fault === 'case-duplicate') c.records.push({ stage: 'case', caseId: 'C06', outcome: 'pass' });
      else if (fault === 'case-failed') {
        const row = c.records.find(r => r.caseId === 'C06');
        assert.ok(row);
        row.outcome = 'fail';
      } else if (fault === 'reference-missing') c.caseArtifacts.shift();
      else if (fault === 'reference-path') ref.path = '../escape.json';
      else if (fault === 'artifact-missing') rmSync(file);
      else if (fault === 'artifact-digest') writeFileSync(file, '{}');
      else if (fault === 'pem-marker') c.extra = 'T031-SYNTHETIC-PEM';
      else if (fault === 'leak') c.extra = SECRET_PAYLOADS[0];
      else {
        const a: Record<string, unknown> = { ...artifact(fault === 'artifact-case' ? 'C07' : 'C06') };
        if (fault === 'artifact-binding') a.binding = { ...binding, candidateSha: 'd'.repeat(40) };
        if (fault === 'artifact-campaign') a.campaignId = 'other';
        if (fault === 'artifact-case') assert.equal(judgeSecurityArtifact(a), true);
        if (fault === 'artifact-judgment') a.security = {};
        const text = JSON.stringify(a);
        writeFileSync(file, text);
        ref.digest = digestOf(text);
      }
      if (fault !== 'campaign-missing')
        writeFileSync(
          campaignPath,
          JSON.stringify(c).replace(
            fault === 'escaped-key' ? '"extra"' : '"ESCAPED_MARKER"',
            fault === 'escaped-key' || fault === 'escaped-value' ? '"' + [...SECRET_PAYLOADS[0]].map(ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '"' : '"ESCAPED_MARKER"',
          ),
        );
      assert.equal(checkSecurityEvidence(dir).exitCode, 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
test('checker refuses an absent campaign directory', () => assert.equal(checkSecurityEvidence(join(tmpdir(), 'security-no-such-campaign')).exitCode, 2));
test('artifact naming is bound to the exact case tuple', () => assert.equal(artifactName('C06', 1, 'evidence'), 'evidence-C06-1.json'));

test('judge rejects missing probe provenance', () => {
  const a = artifact('C06');
  assert.equal(judgeSecurityArtifact({ ...a, security: { ...a.security, observations: a.security.observations.map(o => ({ ...o, provenance: undefined })) } }), false);
});

test('pre-binding provenance only credits invalid repository bounds', () => {
  const a = artifact('C10');
  const observations = a.security.observations.map(o => ({ ...o, provenance: { kind: 'pre-binding' as const, caseId: o.probe } }));
  assert.equal(judgeSecurityArtifact({ ...a, security: { ...a.security, observations } }), false);
  assert.equal(
    judgeSecurityArtifact({ ...a, security: { ...a.security, observations: observations.map((o, i) => (o.probe === 'provider-budget-accounting' ? a.security.observations[i] : o)) } }),
    true,
  );
});

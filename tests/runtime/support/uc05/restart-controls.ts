/** Measured C11/C17 and lost-response witnesses over the shared actual-process driver. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { listUc05CaseFixtures } from './fixtures.ts';
import { counters } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';
import { runRestartScenario } from './restart-process.ts';

function record(input: unknown): Record<string, unknown> {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input));
  return input as Record<string, unknown>;
}

export async function runControlRestartVectors(root: string, terminalOnly = false): Promise<readonly RealObservation[]> {
  const scenarios = terminalOnly
    ? ['ctrl-c', 'terminal-close'].map(vector => ({ caseId: 'C11', vectorId: vector, mode: 'waiting', vector }))
    : [
        ...['missing-flags', 'duplicate-flags', 'malformed-input', 'empty-input', 'eof', 'store-timeout'].map(vector => ({ caseId: 'C11', vectorId: vector, mode: 'waiting', vector })),
        { caseId: 'C17', vectorId: 'restart-while-pending', mode: 'waiting', vector: undefined },
        { caseId: 'C17', vectorId: 'restart-after-rejection', mode: 'rejected', vector: undefined },
        { caseId: 'C20', vectorId: 'commit-response-lost', mode: 'runnable', vector: 'commit-response-lost' },
      ];
  const observations: RealObservation[] = [];
  for (const scenario of scenarios) {
    const selected = join(root, `${scenario.caseId}-${scenario.vectorId}`);
    mkdirSync(selected, { recursive: true });
    const checkpoints = await runRestartScenario(selected, { mode: scenario.mode, ...(scenario.vector === undefined ? {} : { vector: scenario.vector }) });
    const observation = record(checkpoints.restored.observation);
    const request = record(observation['request']);
    const decisionId = request['decisionId'];
    assert.equal(typeof decisionId, 'string');
    const events = observation['events'];
    const resolutions = observation['resolutions'];
    const journal = record(observation['journal']);
    assert.ok(Array.isArray(events) && Array.isArray(resolutions));
    const counts = counters();
    counts.approvalPrompts = events.filter(event => record(event)['type'] === 'approval-request-created' && record(event)['decisionId'] === decisionId).length;
    counts.operatorDecisions = resolutions.filter(resolution => record(resolution)['decisionId'] === decisionId).length;
    assert.deepEqual(journal['claims'], []);
    assert.deepEqual(journal['attempts'], []);
    if (scenario.caseId === 'C17') {
      const metrics = record(Reflect.get(checkpoints.restored, 'metrics'));
      assert.equal(metrics['heldDispatches'], 0);
      assert.equal(metrics['unrelatedDispatches'], 1);
      counts.unrelatedTaskDispatches = 1;
    }
    const fixture = listUc05CaseFixtures().find(row => row.caseId === scenario.caseId);
    assert.ok(fixture);
    observations.push({
      caseId: scenario.caseId,
      vectorId: scenario.vectorId,
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'restart',
      outcome: scenario.caseId === 'C11' ? 'paused' : 'recovered',
      counts,
      proof: { host: process.platform, checkpoints },
    });
  }
  return observations;
}

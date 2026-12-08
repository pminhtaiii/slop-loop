/** Measured material-plan, claim, pause and pending-transaction restart vectors. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { listUc05CaseFixtures } from './fixtures.ts';
import { counters } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';
import { runRestartScenario } from './restart-process.ts';

function record(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export async function runRemainingRestartVectors(root: string): Promise<readonly RealObservation[]> {
  const scenarios = [
    { caseId: 'C15', vector: 'three-slots-fourth-denied', mode: 'plans', outcome: 'prerequisite-denied', compare: true },
    { caseId: 'C18', vector: 'approval-committed-before-claim', mode: 'claims', outcome: 'recovered', compare: false },
    { caseId: 'C18', vector: 'claim-committed-before-dispatch', mode: 'claims', outcome: 'uncertain', compare: false },
    { caseId: 'C20', vector: 'pending-transaction-fails', mode: 'runnable', outcome: 'prerequisite-denied', compare: true },
    { caseId: 'C20', vector: 'decision-transaction-fails', mode: 'runnable', outcome: 'paused', compare: true },
    { caseId: 'C20', vector: 'pending-request-race', mode: 'runnable', outcome: 'conflict', compare: true },
    { caseId: 'C20', vector: 'pause-commits-before-claim', mode: 'claims', outcome: 'paused', compare: false },
    { caseId: 'C20', vector: 'claim-commits-before-pause', mode: 'claims', outcome: 'uncertain', compare: false },
  ];
  const observations: RealObservation[] = [];
  for (const scenario of scenarios) {
    const selected = join(root, `${scenario.caseId}-${scenario.vector}`);
    mkdirSync(selected, { recursive: true });
    const checkpoints = await runRestartScenario(selected, scenario);
    const observed = record(checkpoints.restored.observation);
    const counts = counters();
    if (scenario.mode === 'runnable') {
      const events = observed['events'];
      const resolutions = observed['resolutions'];
      assert.ok(Array.isArray(events) && Array.isArray(resolutions));
      const requests = events.map(record).filter(event => event['type'] === 'approval-request-created');
      // The initial plan approval is a disclosed preparation step. Only action requests belong to these windows.
      const focal = requests.filter(event => event['decisionId'] !== 'plan-uc05-restart-lost-reply');
      counts.approvalPrompts = focal.length;
      counts.operatorDecisions = resolutions.map(record).filter(resolution => focal.some(event => event['decisionId'] === resolution['decisionId'])).length;
      if (scenario.vector === 'pending-request-race') {
        const race = observed['race'];
        assert.ok(Array.isArray(race));
        counts.pendingRequestWinners = race.map(record).filter(result => result['outcome'] === 'pending').length;
      }
    } else {
      const measured = record(observed['counts']);
      for (const [key, value] of Object.entries(measured)) {
        assert.ok(Object.hasOwn(counts, key));
        assert.ok(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
        Reflect.set(counts, key, value);
      }
    }
    const fixture = listUc05CaseFixtures().find(row => row.caseId === scenario.caseId);
    assert.ok(fixture);
    observations.push({
      caseId: scenario.caseId,
      vectorId: scenario.vector,
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'restart',
      outcome: scenario.outcome,
      counts,
      proof: { host: process.platform, checkpoints },
    });
  }
  return observations;
}

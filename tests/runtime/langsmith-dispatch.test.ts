import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareControlledUC03Host } from '../../src/runtime/uc03-host-bootstrap.ts';
import { traceAgentStep } from '../../src/runtime/langsmith-tracing.ts';
import type { CoderTurnInputV02 } from '../../src/uc03/agent-types.ts';
import { runControlledUC03GraphV02 } from '../../src/uc03/graph-v02.ts';
import { collector } from './support/langsmith-runs.ts';
import { controlledGeneratedPlanFixture } from './support/uc03/controlled-host-journey.ts';

for (const wrapModel of [false, true])
  test(`only dispatched coder requests contribute spans and usage (wrapped: ${wrapModel})`, async () => {
    const { trace, runs } = collector();
    const fixture = await controlledGeneratedPlanFixture({ wrapModel });
    const host = prepareControlledUC03Host(fixture.host.inputs);
    assert.equal(host.status, 'controlled-ready');
    const agent = fixture.config.generation?.agent;
    assert.ok(agent);
    let last: CoderTurnInputV02 | undefined;
    const agentFor = (input: CoderTurnInputV02) => {
      last = input;
      return agent;
    };
    const result = await trace(
      () => runControlledUC03GraphV02(fixture.task, host.ports, { ...host.config, generation: { agentFor } }),
      value => value.outcome,
    );
    assert.equal(result.outcome, 'pending-approval');
    const input = last;
    assert.ok(input && input.evidence.length > 0);
    const turn = (value: CoderTurnInputV02) =>
      trace(
        () =>
          traceAgentStep(
            'Investigate',
            () => agent.turn(value),
            () => 'COMPLETED',
          ),
        () => 'COMPLETED',
      );
    const refused = await turn({ ...input, evidence: [] });
    assert.equal(refused.outcome, 'invalid');
    assert.equal((await turn(input)).outcome, 'proposal');
    assert.deepEqual(fixture.modelCalls, ['coder:propose-plan', 'coder:propose-plan']);
    const models = (await runs()).filter(run => run.run_type === 'llm');
    assert.equal(models.length, fixture.modelCalls.length);
    const usage = { outcome: 'success', inputTokens: 1, outputTokens: 1, billableTokens: 2 };
    assert.deepEqual(
      models.map(run => run.outputs),
      [usage, usage],
    );
  });

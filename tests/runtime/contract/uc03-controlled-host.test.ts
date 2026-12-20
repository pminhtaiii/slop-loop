import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareControlledUC03Host, prepareUC03Host, type UC03HostInputs } from '../../../src/runtime/uc03-host-bootstrap.ts';
import { runControlledUC03GraphV02, runUC03GraphV02 } from '../../../src/uc03/graph-v02.ts';
import { REQUIRED_PORTS_V02_METHODS, UC03_PRODUCTION_COMPONENTS_V02, portDeclarationsV02, type UC03GraphConfigV02, type UC03GraphPortsV02 } from '../../../src/uc03/graph-types-v02.ts';
import type { OwnerDelivery } from '../../../src/runtime/evaluation-composition.ts';
import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../../../src/foundation/gemini.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { parseCoderProposalWithCommentary } from '../../../src/uc03/agent-proposal.ts';
import { createCommentaryTracker, type BoundCommentaryUpdate } from '../../../src/runtime/specialist-commentary.ts';
import { createFixtureBugTask, createFixtureProviderRequest, createFixtureTaskState, createFixtureSourceEvidence } from '../support/uc03/port-fixtures.ts';
import { createWorkflowDriver } from '../../../eval/uc03/workflow-driver.ts';
import type { EvaluationCaseSpec, WorkflowCaseContext } from '../../../eval/uc03/types.ts';

const revision = 'a'.repeat(40);
const digest = `sha256:${'b'.repeat(64)}`;
const hostComponents = ['guardedRead', 'baselineEvidence', 'hostAuthority', 'contextSource'];
const config: UC03GraphConfigV02 = {
  trustedExpectedContext: {
    taskId: 'task-calc-001',
    workspaceId: 'workspace-001',
    repositoryId: 'repo-calc',
    revisionDigest: digest,
    criteriaDigest: digest,
    checkSetDigest: digest,
    expectedTestFiles: ['tests/test_calculator.py'],
  },
};

function fixture() {
  const calls: string[] = [];
  const adapters = Object.fromEntries(
    UC03_PRODUCTION_COMPONENTS_V02.map(component => [
      component,
      {
        provenance: 'mock',
        ...portDeclarationsV02(component),
        ...Object.fromEntries(
          REQUIRED_PORTS_V02_METHODS[component].map(method => [
            method,
            () => {
              calls.push(`${component}.${method}`);
              return undefined;
            },
          ]),
        ),
      },
    ]),
  );
  const inputs: UC03HostInputs = {
    owner: UC03_PRODUCTION_COMPONENTS_V02.filter(component => !hostComponents.includes(component)).map(component => ({
      component,
      id: `fixture-${component}`,
      contractVersion: 'controlled-owner/1',
      revision,
      provenance: 'mock',
      adapter: adapters[component],
    })) as OwnerDelivery[],
    producers: Object.fromEntries(hostComponents.map(component => [component, adapters[component]])) as unknown as UC03HostInputs['producers'],
    pins: { contractVersion: 'controlled-owner/1', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, revision])) },
    identity: { profileId: 'controlled', profileDigest: digest, configDigest: digest, pricingDigest: digest },
    config,
  };
  return { inputs, calls, adapters };
}

test('controlled readiness is explicitly tagged and production still rejects the same mocks', () => {
  const { inputs, calls } = fixture();
  assert.equal(prepareControlledUC03Host(inputs).status, 'controlled-ready');
  assert.equal(prepareUC03Host(inputs).status, 'unavailable');
  assert.deepEqual(calls, []);
});

test('controlled admission refuses a real-declared effectful adapter before any call', () => {
  const { inputs, calls, adapters } = fixture();
  adapters['modelPort'] = { ...adapters['modelPort'], provenance: 'real' } as (typeof adapters)[string];
  const owner = inputs.owner.map(delivery => (delivery.component === 'modelPort' ? ({ ...delivery, adapter: adapters['modelPort'] } as OwnerDelivery) : delivery));
  assert.equal(prepareControlledUC03Host({ ...inputs, owner }).status, 'unavailable');
  assert.deepEqual(calls, []);
});

test('missing pin inventory or owner registry is unavailable without invoking ports', () => {
  const { inputs, calls } = fixture();
  for (const malformed of [
    { ...inputs, pins: { contractVersion: 'controlled-owner/1' } },
    { ...inputs, owner: undefined },
  ]) {
    assert.equal(prepareControlledUC03Host(malformed as unknown as UC03HostInputs).status, 'unavailable');
  }
  assert.deepEqual(calls, []);
});

test('only the controlled entry admits mock ports to the shared runner', async () => {
  const { inputs, calls } = fixture();
  const ready = prepareControlledUC03Host(inputs);
  assert.equal(ready.status, 'controlled-ready');
  if (ready.status !== 'controlled-ready') return;
  const refused = await runUC03GraphV02(createFixtureBugTask(), ready.ports, config);
  assert.match(refused.reasons[0] ?? '', /PRODUCTION_ADMISSION_REFUSED/u);
  assert.deepEqual(calls, []);
  const observed = await runControlledUC03GraphV02(createFixtureBugTask(), ready.ports, config);
  assert.deepEqual(observed.reasons, ['Authoritative task state is missing']);
  assert.deepEqual(calls, ['statePort.loadTask']);
  const substituted = { ...ready.ports, modelPort: { ...ready.ports.modelPort, provenance: 'real' } } as UC03GraphPortsV02;
  const blocked = await runControlledUC03GraphV02(createFixtureBugTask(), substituted, config);
  assert.match(blocked.reasons[0] ?? '', /CONTROLLED_ADMISSION_REFUSED/u);
  assert.deepEqual(calls, ['statePort.loadTask']);
});

test('the workflow driver refuses a controlled binding in a real case context', async () => {
  const { inputs, calls } = fixture();
  const ready = prepareControlledUC03Host(inputs);
  assert.equal(ready.status, 'controlled-ready');
  if (ready.status !== 'controlled-ready') return;
  const entry = {
    catalogEntryId: 'controlled-case',
    caseId: 'C02',
    version: '1',
    caseDigest: digest,
    publicTaskDigest: digest,
    initialRepositoryDigest: digest,
    fixturePath: 'host-only',
    fixtureDigest: digest,
    grader: { version: '1', digest, path: 'host-only' },
  };
  const driver = createWorkflowDriver(new Map([['C02', { entry, task: createFixtureBugTask(), expectedWait: null, controlled: ready }]]));
  const spec: EvaluationCaseSpec = {
    caseId: 'C02',
    name: 'controlled boundary',
    description: 'no tier promotion',
    category: 'clarification',
    required: true,
    expectedOutcome: 'INCOMPLETE',
    requirements: ['SC-006'],
  };
  const context: WorkflowCaseContext = {
    spec,
    mode: 'real',
    tier: 'real-integration',
    manifestDigest: digest,
    configDigest: digest,
    profileDigest: digest,
    pricingDigest: digest,
    adapterVersions: ['controlled/1'],
    requestedModel: 'controlled',
  };
  const refused = await driver.executeCase(spec, context);
  assert.ok(typeof refused === 'object' && refused !== null && 'blocked' in refused && 'effects' in refused);
  assert.equal(refused.blocked, 'prerequisite-unavailable');
  assert.equal(refused.effects, 'none');
  assert.deepEqual(calls, []);
  const observed = await driver.executeCase(spec, { ...context, mode: 'mock', tier: 'controlled' });
  assert.ok(typeof observed === 'object' && observed !== null && 'workflowOutcome' in observed);
  assert.equal(observed.workflowOutcome, 'INCOMPLETE');
  assert.deepEqual(calls, ['statePort.loadTask']);
});

test('strict and legacy completed responses preserve the action, dispatch and usage with or without narration', async () => {
  for (const endpoint of [GROQ_ENDPOINT, GEMINI_ENDPOINT]) {
    const strict = endpoint === GROQ_ENDPOINT;
    const modelId = strict ? 'openai/gpt-oss-120b' : 'gemini-3.5-flash-lite';
    const request = createFixtureProviderRequest({ modelId, purpose: 'propose-patch', maxInputTokens: 8192, maxBillableTokens: 10240 });
    const payload = buildTransportPayload(createFixtureTaskState(), [createFixtureSourceEvidence()], request);
    const action = { kind: 'inspect', proposalId: 'p1', operation: 'read_file', args: { path: 'src/calculator.py' } };
    const text = 'I will check the denominator before division.';
    async function execute(narrate: boolean, required: boolean, prose: boolean) {
      let calls = 0;
      const transport = createDeepSeekTransport({
        endpoint,
        apiKey: 'controlled-test-key',
        pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
        fetch: async (_, init) => {
          calls++;
          const body = JSON.parse(String(init?.body)) as { response_format: { type: string }; stream: boolean };
          assert.equal(body.response_format.type, strict ? 'json_schema' : 'json_object');
          assert.equal(body.stream, false);
          // Exercise the decoder even when a controlled response includes extra prose outside the requested strict schema.
          const proposal = prose ? { ...action, commentary: { purpose: 'direction_change', text } } : action;
          const content = JSON.stringify(strict ? { proposal } : proposal);
          return Response.json({
            model: modelId,
            choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 },
          });
        },
      });
      const result = await transport.execute(payload);
      assert.ok('proposal' in result, JSON.stringify(result));
      const parsed = parseCoderProposalWithCommentary(result.proposal.content);
      assert.ok(parsed.result.ok);
      const messages: BoundCommentaryUpdate[] = [];
      if (narrate) {
        const tracker = createCommentaryTracker(request.runId, update => {
          if (!update.confirmedOutcome) messages.push(update);
        });
        tracker.assign('coder', 'assignment_start');
        if (required) tracker.confirmed('verification_failed');
        tracker.onProposal({ role: 'coder', proposalKind: parsed.result.value.kind, commentary: parsed.commentary });
        assert.equal(tracker.flushPendingFallback(), undefined);
      }
      return { facts: { calls, action: parsed.result.value, usage: result.observedUsage }, messages };
    }
    const baseline = await execute(false, false, false);
    assert.equal(baseline.facts.calls, 1);
    assert.deepEqual(baseline.facts.action, action);
    assert.equal(baseline.facts.usage?.billableTokens, 160);
    for (const required of [true, false]) {
      for (const prose of [true, false]) {
        const { facts, messages } = await execute(true, required, prose);
        assert.deepEqual(facts, baseline.facts);
        assert.deepEqual(
          messages.map(m => [m.text, m.fallback]),
          prose ? [[text, false]] : required ? [['The previous check did not pass.', true]] : [],
        );
      }
    }
  }
});

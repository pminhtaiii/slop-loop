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
        controlledStreaming: strict,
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
      const result = await withSpecialistTurn(
        request,
        () => assert.fail('completed route emitted a preview'),
        () => transport.execute(payload),
      );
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

import { withSpecialistTurn } from '../../../src/foundation/specialist-preview.ts';

const modelId = 'gemini-3.5-flash-lite';
const usage = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 170 };
const pricing = { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 };
const intention = 'I will inspect the failure. I will trace the cause.';
const start = '{"commentary":{"purpose":"intention","text":"';
const end = '"},"kind":"stop","proposalId":"p1","reasonCode":"blocked","summary":"ok","evidenceRefs":[]}';
function packet(content: string, finish: string | null = null) {
  return 'data: ' + JSON.stringify({ model: modelId, choices: [{ index: 0, delta: { content }, finish_reason: finish }] }) + '\n\n';
}
const done = 'data: ' + JSON.stringify({ model: modelId, choices: [], usage }) + '\n\ndata: [DONE]\n\n';

test('controlled Investigator waits for an exact period and never projects a suffix', async () => {
  for (const suffix of ['', ' injected']) {
    const request = createFixtureProviderRequest({ modelId, purpose: 'propose-plan', maxInputTokens: 8192, maxBillableTokens: 10240 });
    const payload = buildTransportPayload(createFixtureTaskState(), [createFixtureSourceEvidence()], request);
    const drafts: string[] = [];
    let calls = 0;
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const transport = createDeepSeekTransport({
      endpoint: GEMINI_ENDPOINT,
      pricing,
      apiKey: 'controlled-test-key',
      controlledStreaming: true,
      fetch: async (_, init) => {
        calls++;
        assert.match(String(init?.body), /"stream":true/);
        return new Response(readable);
      },
    });
    const pending = withSpecialistTurn(
      request,
      text => drafts.push(text),
      () => transport.execute(payload),
    );
    const send = async (data: string) => {
      await writer.write(Buffer.from(data));
      await new Promise(resolve => setImmediate(resolve));
    };
    await send(packet(start + 'I will inspect the failure' + suffix));
    assert.deepEqual([...drafts], []);
    await send(packet('.'));
    assert.deepEqual([...drafts], suffix ? [] : ['I will inspect the failure.']);
    await send(packet(' I will trace the cause.'));
    assert.deepEqual([...drafts], suffix ? [] : ['I will inspect the failure.', intention]);
    await send(packet(end, 'stop') + done);
    await writer.close();
    const result = await pending;
    assert.ok('proposal' in result, JSON.stringify(result));
    assert.ok(parseCoderProposalWithCommentary(result.proposal.content).result.ok);
    assert.equal(result.observedUsage.billableTokens, 170);
    assert.equal(calls, 1);
  }
});

import { createFixtureProviderAdmissionContextV02, createFixtureReviewerRequest } from '../support/uc03/port-fixtures.ts';
import { createRuntimeReviewer, reviewerContextDigest } from '../../../src/foundation/reviewer.ts';
import { executeTransport } from '../../../src/foundation/model.ts';
import { DEEPSEEK_REVIEW_PROMPT, REVIEW_SYSTEM_TEXT, STREAM_REVIEW_PROMPT } from '../../../src/foundation/deepseek-review-profile.ts';

async function scriptedGemini(wire: string, timeoutMs = 2000, hang = false) {
  const request = createFixtureProviderRequest({ modelId, purpose: 'propose-plan', maxInputTokens: 8192, maxBillableTokens: 10240, timeoutMs });
  const payload = buildTransportPayload(createFixtureTaskState(), [], request);
  const drafts: string[] = [];
  let calls = 0,
    cancelled = false;
  const transport = createDeepSeekTransport({
    endpoint: GEMINI_ENDPOINT,
    apiKey: 'controlled-test-key',
    controlledStreaming: true,
    pricing,
    fetch: async () => {
      calls++;
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const byte of Buffer.from(wire)) controller.enqueue(Uint8Array.of(byte));
            if (!hang) controller.close();
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    },
  });
  const result = await withSpecialistTurn(
    request,
    text => drafts.push(text),
    () => transport.execute(payload),
  );
  assert.equal(calls, 1);
  return { result, drafts, cancelled };
}

test('split bytes, escapes, unsafe commentary and malformed actions cannot cross the draft boundary', async () => {
  const first = 'I will inspect the failure.';
  for (const [value, expected] of [
    [start + 'I will inspect the failure\\u002e' + end, true],
    [start + 'I will inspect the failure\u{1f525}.' + end, false],
    [start + 'Bearer abcdefghijkl' + end, false],
    [start + '<script>private</script>' + end, false],
    [start + '--- a/private.py\\n+++ b/private.py' + end, false],
    [start.replace('intention', 'observation') + first + end, false],
    [start.replace('commentary', 'reasoning') + first + end, false],
    [start.replace('commentary', 'tool_arguments') + first + end, false],
    [start.replace('"text"', '"purpose":"intention","text"') + first + end, false],
    [start.replace('"text"', '"evidenceRefs":["foreign"],"text"') + first + end, false],
    [start + first + end.replace('"stop"', '"nope"'), true],
  ] as const) {
    const { result, drafts } = await scriptedGemini(packet(value.slice(0, -end.length - 2)) + packet(value.slice(-end.length - 2, -end.length)) + packet(value.slice(-end.length), 'stop') + done);
    assert.deepEqual(drafts.filter(Boolean), expected ? [first] : []);
    assert.ok('proposal' in result);
    const parsed = parseCoderProposalWithCommentary(result.proposal.content);
    assert.equal(parsed.result.ok, !/nope|tool_arguments|reasoning/u.test(value));
    if (/private|Bearer/u.test(value)) assert.equal(parsed.commentary, undefined);
  }
  for (const n of [480, 481]) {
    const { result } = await scriptedGemini(packet(start + '\u{1f525}'.repeat(240) + (n === 481 ? 'x' : '') + end, 'stop') + done);
    assert.ok('proposal' in result);
    const parsed = parseCoderProposalWithCommentary(result.proposal.content);
    assert.ok(parsed.result.ok);
    assert.equal(parsed.commentary?.text.length, n === 480 ? 480 : undefined);
  }
});

test('incomplete usage, non-stop finish, tool requests and timeout follow transport failure accounting without retry', async () => {
  const answer = packet(start + intention + end, 'stop');
  const completed = await scriptedGemini(answer + done);
  assert.deepEqual(completed.drafts, []);
  const duplicate = await scriptedGemini(packet(start + intention) + packet(end.replace('"}', '","text":"hidden"}'), 'stop') + done);
  assert.ok('proposal' in duplicate.result && !parseCoderProposalWithCommentary(duplicate.result.proposal.content).commentary);
  assert.deepEqual(duplicate.drafts, [intention, '']);
  const missing = await scriptedGemini(answer + 'data: [DONE]\n\n');
  assert.ok('outcome' in missing.result && missing.result.outcome === 'invalid' && !missing.result.observedUsage);
  for (const input of [answer.replace('"stop"}]', '"length"}]'), answer.replace('"delta":{', '"delta":{"tool_calls":[{"arguments":"private"}],')]) {
    const { result, drafts } = await scriptedGemini(input + done);
    assert.ok('outcome' in result && result.outcome === 'invalid', JSON.stringify(result));
    assert.equal(result.observedUsage?.billableTokens, 170);
    assert.doesNotMatch(JSON.stringify(drafts), /private/);
  }
  const timed = await scriptedGemini(packet(start + intention), 100, true);
  assert.ok('outcome' in timed.result && timed.result.outcome === 'uncertain');
  assert.equal(timed.cancelled, true);
  const aborted = await scriptedGemini(packet(start + intention));
  assert.ok('outcome' in aborted.result && aborted.result.outcome === 'uncertain');
});

test('only the compatible profile separates prose before strict review, preserving disposition and admission', async () => {
  const task = createFixtureBugTask();
  const diff = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1 @@\n-old\n+new\n';
  const request = createFixtureReviewerRequest({
    modelId,
    purpose: 'final-review',
    maxInputTokens: 16384,
    maxBillableTokens: 20000,
    maxCostUsd: 1,
    contextDigest: reviewerContextDigest(task, diff, [], digest, { runId: 'run-001', expectedTaskStateVersion: 1 }) ?? '',
  });
  const admission = createFixtureProviderAdmissionContextV02({ providerRequest: request, role: 'reviewer', runnableNode: 'Review' });
  const prose = 'I will review the patch. I will check the requirements.';
  async function run(status: string, include: boolean, profile: 'stream' | 'legacy' | 'missing' = 'stream', admitted = true, padding = 0) {
    const drafts: string[] = [];
    const bodies: string[] = [];
    const content = JSON.stringify({
      ...(include ? { commentary: { purpose: 'intention', text: prose } } : {}),
      status,
      findings: status === 'findings' ? [{ file: 'src/calculator.py', line: 1, side: 'new', severity: 'warning', message: 'Missing check', evidenceRef: 'ref-1' }] : [],
    });
    const transport = createDeepSeekTransport({
      endpoint: GEMINI_ENDPOINT,
      apiKey: 'controlled-test-key',
      pricing,
      controlledStreaming: true,
      reviewPrompt: profile === 'missing' ? undefined : { ...(profile === 'legacy' ? DEEPSEEK_REVIEW_PROMPT : STREAM_REVIEW_PROMPT), maxOutputBytes: 131072, maxResponseBytes: 262144 },
      fetch: async (_, init) => {
        bodies.push(String(init?.body));
        return profile === 'legacy'
          ? Response.json({ model: modelId, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage })
          : new Response(
              (include
                ? packet(start + 'I will review the patch.') + packet(' I will check the requirements.') + packet(content.slice(start.length + prose.length), 'stop')
                : packet(content + ' '.repeat(padding), 'stop')) + done,
            );
      },
    });
    const reviewer = createRuntimeReviewer({
      resolveRepoDigest: () => digest,
      model: { provenance: 'mock', propose: (state, evidence, req) => executeTransport(transport, buildTransportPayload(state, evidence, req), req) },
    });
    const result = await withSpecialistTurn(
      request,
      text => drafts.push(text),
      () => reviewer.review(task, diff, [], request, admitted ? admission : { ...admission, role: 'coder' }),
    );
    assert.equal(bodies.length, profile === 'missing' || !admitted ? 0 : 1, reviewer.lastFailureReason);
    assert.deepEqual(drafts, profile === 'stream' && include && admitted ? ['I will review the patch.', prose] : []);
    if (profile === 'legacy') {
      const body = JSON.parse(bodies[0] ?? '') as { messages: { content: string }[]; stream: boolean };
      assert.equal(body.messages[0]?.content, REVIEW_SYSTEM_TEXT);
      assert.equal(body.stream, false);
    }
    return result;
  }
  for (const status of ['accepted', 'findings', 'invalid']) {
    const baseline = await run(status, false);
    assert.equal(baseline.status, status);
    assert.deepEqual(await run(status, true), baseline);
  }
  assert.equal((await run('accepted', true, 'legacy')).status, 'invalid');
  assert.equal((await run('accepted', false, 'legacy')).status, 'accepted');
  assert.equal((await run('accepted', true, 'missing')).status, 'invalid');
  assert.equal((await run('accepted', true, 'stream', false)).status, 'invalid');
  assert.equal((await run('accepted', false, 'stream', true, 65536)).status, 'accepted');
  assert.equal((await run('accepted', false, 'stream', true, 131072)).status, 'invalid');
});

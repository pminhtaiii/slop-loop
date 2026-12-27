/** GitHub, triage and planning reuse the SAVE10 loopback. Only external edit and review responses differ. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { GROQ_ENDPOINT } from '../../src/foundation/groq.ts';
import { credential, model, openProvider } from './repair-provider.mjs';

const original = '        total = apply_discount(price(items, code), code)';
const corrected = '        total = price(items, code)';
const narrowed = '        total = price(items, code if code == "SAVE10" else None)';
const failing = ['        total = price(items, code or "SAVE10")', '        total = price(items, "SAVE10")', '        total = price(items, "SAVE10" if code is None else code)'];
const message = 'Keep the pricing module responsible for all discount codes. Do not hardcode SAVE10.';

function review(scenario, prompt, evidence) {
  assert.equal(prompt.request.purpose, 'final-review');
  const diff = prompt.untrustedEvidence.find(row => row.path === 'review/diff.patch').content;
  assert.ok(diff.includes('orders.py'));
  const previous = evidence.reviews.at(-1);
  const findings = scenario === 'FEEDBACK' && !previous;
  assert.notEqual(prompt.request.providerRequestId, previous?.request.providerRequestId);
  assert.ok(diff.split('\n').includes('+' + (findings ? narrowed : corrected)));
  assert.ok(evidence.reviews.length < (scenario === 'FEEDBACK' ? 2 : 1) && scenario !== 'EXHAUSTION');
  evidence.reviews.push(prompt);
  if (findings) return { status: 'findings', findings: [{ file: 'orders.py', line: 10, side: 'new', severity: 'error', message }] };
  return { status: 'accepted', findings: [] };
}

function edit(scenario, prompt, schema, evidence, turn) {
  const round = evidence.edits.length;
  assert.equal(prompt.request.purpose, round === 0 ? 'propose-patch' : 'propose-repair');
  assert.ok(round < (scenario === 'EXHAUSTION' ? 3 : 2));
  const proposalId = 'revision-' + turn;
  const [kind] = schema.properties.proposal.properties.kind.enum;
  const path = 'orders.py';
  if (kind === 'inspect') return { proposal: { kind, proposalId, operation: 'read_file', args: { path } } };
  assert.equal(kind, 'propose-patch');
  const before = evidence.edits.at(-1)?.after ?? original;
  const after = scenario === 'EXHAUSTION' ? failing[round] : round ? corrected : scenario === 'FEEDBACK' ? narrowed : failing[0];
  const approvedPlanRef = prompt.task.plan.decisionRef;
  const file = prompt.untrustedEvidence.find(entry => entry.path === path);
  assert.ok(file.content.includes(before));
  if (round > 0) {
    const failure = prompt.untrustedEvidence.find(entry => entry.path.startsWith('_observations/repair-failure-'));
    assert.equal(failure.revisionDigest, file.revisionDigest);
    if (scenario === 'FEEDBACK') {
      assert.equal(prompt.reviewFindings.reviewId, 'review-' + evidence.reviews[0].request.providerRequestId);
      assert.equal(prompt.reviewFindings.findings[0].message, message);
    }
    evidence.failures.push(JSON.parse(failure.content));
  }
  evidence.edits.push({ after, approvedPlanRef, revision: file.revisionDigest });
  return { proposal: { kind, proposalId, approvedPlanRef, path, before, after } };
}

export async function openRevisionProvider(directory, scenario) {
  const base = await openProvider(directory);
  const native = globalThis.fetch;
  const evidence = { edits: [], failures: [], reviews: [] };
  let rejected = 0;
  let beforeCorrection;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/revision');
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        assert.ok(raw.length <= 1048576);
      }
      const body = JSON.parse(raw);
      assert.equal(body.model, model);
      assert.equal(body.stream, false);
      const text = body.messages.at(-1).content;
      const prompt = JSON.parse(text.slice(text.indexOf('{')));
      let reply;
      if (body.response_format.type === 'json_object') {
        base.calls.review++;
        reply = review(scenario, prompt, evidence);
      } else {
        assert.equal(body.response_format.json_schema.name, 'source_edit');
        reply = edit(scenario, prompt, body.response_format.json_schema.schema, evidence, ++base.calls.coder);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          id: 'chatcmpl-revision',
          model,
          object: 'chat.completion',
          choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }],
          usage: { prompt_tokens: 120, completion_tokens: 98, total_tokens: 218 },
        }),
      );
    } catch (error) {
      rejected++;
      const line = error.stack?.split(import.meta.url)[1]?.match(/^:(\d{1,5}):/)?.[1];
      console.error('Revision provider rejected', line ?? 'unknown');
      res.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const local = 'http://127.0.0.1:' + server.address().port + '/revision';
  return {
    ...base,
    evidence,
    rejected: () => rejected + base.rejected(),
    observeCorrection(callback) {
      beforeCorrection = callback;
    },
    async transport(endpoint, init) {
      if (endpoint !== GROQ_ENDPOINT) return base.transport(endpoint, init);
      const format = JSON.parse(init.body).response_format;
      if (format?.type !== 'json_object' && format?.json_schema?.name !== 'source_edit') return base.transport(endpoint, init);
      if (init.method !== 'POST' || new Headers(init.headers).get('authorization') !== 'Bearer ' + credential) {
        rejected++;
        throw Error('Unexpected provider credentials');
      }
      if (format.json_schema?.name === 'source_edit' && evidence.edits.length && beforeCorrection) {
        const observe = beforeCorrection;
        beforeCorrection = undefined;
        await observe();
      }
      return native(local, { method: 'POST', redirect: 'error', signal: init.signal, body: init.body });
    },
    async close() {
      await Promise.all([base.close(), new Promise(resolve => server.close(resolve))]);
    },
  };
}

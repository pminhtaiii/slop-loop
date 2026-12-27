/** Loopback transport only. Production readers, triage, generation and review validate these wire responses. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGithubReader } from '../../scripts/pilot/github.mjs';
import { GROQ_ENDPOINT } from '../../src/foundation/groq.ts';

export const model = 'openai/gpt-oss-120b';
export const credential = 'local-assurance-only';
const decision = 'https://generativelanguage.googleapis.com/v1beta/decisions';
const project = 'orchard/store';
const url = 'https://github.com/' + project + '/issues/42';
const commit = 'a'.repeat(40);
const approved = { 42: '483' };
const issue = {
  id: 483,
  number: 42,
  title: 'Checkout pricing',
  comments: 0,
  body: JSON.parse(readFileSync('scripts/pilot/cases.json', 'utf8'))['double-discount'].body,
  html_url: url,
  updated_at: '2026-12-01T00:00:00Z',
};
const patch = [
  '--- a/orders.py',
  '+++ b/orders.py',
  '@@ -7,6 +7,6 @@',
  '         self.orders = []',
  ' ',
  '     def checkout(self, items, code=None):',
  '-        total = apply_discount(price(items, code), code)',
  '+        total = price(items, code)',
  '         self.orders.append(total)',
  '         return total',
  '',
].join('\n');

function triage(turn) {
  if (turn === 1) return { result: { kind: 'tool-request', request: { kind: 'read', path: 'orders.py' } } };
  assert.equal(turn, 2);
  const unknown = { summary: 'Unknown', known: false, evidenceIds: [] };
  const assertionIds = ['discount'];
  const evidenceIds = ['report'];
  return {
    result: {
      kind: 'assessment',
      proposal: {
        classification: { value: 'defect', assertionIds },
        destination: { value: 'repair', reason: { id: 'route', text: 'Correct the reported checkout defect.', basis: 'inference', evidenceIds } },
        severity: { value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown, assertionIds },
        assertions: [{ id: 'discount', basis: 'fact', text: 'Reporter describes a double discount.', evidenceIds }],
        uncertainties: [],
        questions: [],
      },
    },
  };
}

function proposal(prompt, turn) {
  const paths = ['orders.py'];
  const proposalId = 'suggestion-' + turn;
  if (turn === 1) return { kind: 'inspect', proposalId, operation: 'read_file', args: { path: 'orders.py' } };
  if (turn === 2)
    return {
      kind: 'propose-plan',
      proposalId,
      diagnosis: 'Checkout applies SAVE10 twice, charging 810 instead of 900 cents.',
      strategy: 'Use price(items, code) once. Run SAVE10 and pytest.',
      suspectedLocations: paths,
      scopedPaths: paths,
      evidenceRefs: paths,
    };
  assert.equal(turn, 3);
  const approvedPlanRef = JSON.parse(prompt).task.plan.decisionRef;
  assert.ok(approvedPlanRef);
  return { kind: 'propose-patch', proposalId, diff: patch, targetPaths: paths, approvedPlanRef };
}

function response(path, body, calls, evidence, prior) {
  // In a replacement PID only a fresh review may follow the original, metered patch.
  if (prior) {
    assert.equal(path, '/model');
    assert.equal(body.response_format.type, 'json_object');
    assert.equal(body.response_format.json_schema, undefined);
    assert.equal(calls.coder, 0);
  }
  if (path === '/decision') {
    assert.equal(body.model, 'gemini-decision-2');
    assert.ok(body.input.includes('SAVE10'));
    assert.equal(++calls.decision, 1);
    const yes = { type: 'noul', noul: 1, confidence: 1 };
    return {
      answers: {
        choice: { type: 'choice', choice: 'repair', probabilities: { repair: 1, question: 0, other: 0 }, confidence: 1 },
        complete: yes,
        inScope: yes,
      },
      usage: { total_input_tokens: 120, total_output_tokens: 24 },
    };
  }
  assert.equal(path, '/model');
  assert.equal(body.model, model);
  assert.equal(body.stream, false);
  const schema = body.response_format.json_schema?.name;
  const prompt = body.messages.at(-1).content;
  let reply;
  if (schema === 'triage_response') reply = triage(++calls.triage);
  else if (schema === 'coder_proposal') reply = { proposal: proposal(prompt, ++calls.coder) };
  else if (schema === 'source_edit') {
    const turn = ++calls.coder;
    const fields = body.response_format.json_schema.schema.properties.proposal.properties;
    assert.equal(fields.kind.enum.length, 1);
    const kind = fields.kind.enum[0];
    const proposalId = 'suggestion-' + turn;
    if (kind === 'inspect') {
      assert.equal(turn, 3);
      reply = { proposal: { kind, proposalId, operation: 'read_file', args: { path: 'orders.py' } } };
    } else {
      assert.equal(kind, 'propose-patch');
      assert.ok(turn === 3 || turn === 4);
      const task = JSON.parse(prompt).task;
      reply = {
        proposal: {
          kind,
          proposalId,
          approvedPlanRef: task.plan.decisionRef,
          path: 'orders.py',
          before: '        total = apply_discount(price(items, code), code)',
          after: '        total = price(items, code)',
        },
      };
    }
  } else {
    assert.equal(body.response_format.type, 'json_object');
    assert.ok([3, 4].includes(prior ? prior.coder : calls.coder));
    const review = JSON.parse(prompt.slice(prompt.indexOf('{')));
    assert.equal(review.request.purpose, 'final-review');
    evidence.review = review;
    assert.equal(++calls.review, 1);
    assert.match(prompt, /orders\.py/);
    reply = { status: 'accepted', findings: [] };
  }
  return {
    id: 'chatcmpl-assurance',
    model,
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(reply) } }],
    usage: { prompt_tokens: 120, completion_tokens: 98, total_tokens: 218 },
  };
}

export async function openProvider(directory, previousCalls) {
  const prior = previousCalls === undefined ? undefined : Object.freeze({ ...previousCalls });
  if (prior) {
    assert.ok([3, 4].includes(prior.coder));
    assert.deepEqual(prior, { decision: 1, triage: 2, coder: prior.coder, review: 0 });
  }
  const calls = { decision: 0, triage: 0, coder: 0, review: 0 };
  const evidence = {};
  const native = globalThis.fetch;
  let rejected = 0;
  const reads = new Map([
    ['/repo', { id: 9451, full_name: project, private: true }],
    ['/repo/issues/42', issue],
    ['/issue', issue],
    ['/comments', []],
    ['/head', { sha: commit }],
  ]);
  const server = createServer(async (req, res) => {
    try {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'GET' && reads.has(req.url)) return res.end(JSON.stringify(reads.get(req.url)));
      assert.equal(req.method, 'POST');
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        assert.ok(raw.length <= 1048576);
      }
      res.end(JSON.stringify(response(req.url, JSON.parse(raw), calls, evidence, prior)));
    } catch {
      rejected++;
      res.writeHead(400).end();
    }
  });
  await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept));
  const local = 'http://127.0.0.1:' + server.address().port;
  const read = async (path, signal) => {
    const result = await native(local + path, { signal, redirect: 'error' });
    assert.ok(result.ok);
    return result.json();
  };
  const source = {
    project,
    repositoryId: '9451',
    commit,
    source: resolve(directory),
    revision: '765e94aaddea6c05ee36dccd34d25a14ad78f2aaea722a0e53c977aac469f444',
    operationTimeoutMs: 300000,
  };
  source.mcp = createGithubReader({
    source,
    approved,
    api: (path, signal) => read('/repo' + path, signal),
    get(tool, args, signal) {
      if (tool === 'get_commit' && args.sha === 'main') return read('/head', signal);
      if (tool === 'issue_read' && args.issue_number === 42 && ['get', 'get_comments'].includes(args.method)) return read(args.method === 'get' ? '/issue' : '/comments', signal);
      rejected++;
      throw Error('Unexpected GitHub read');
    },
  });
  async function transport(endpoint, init) {
    const headers = new Headers(init?.headers);
    const valid = endpoint === GROQ_ENDPOINT ? headers.get('authorization') === 'Bearer ' + credential : endpoint === decision && headers.get('x-goog-api-key') === credential;
    if (!valid || init.method !== 'POST') {
      rejected++;
      throw Error('Unexpected provider call');
    }
    return native(local + (endpoint === decision ? '/decision' : '/model'), {
      method: 'POST',
      redirect: 'error',
      body: init.body,
      signal: init.signal,
    });
  }
  return { transport, url, source, approved, calls, evidence, rejected: () => rejected, close: () => new Promise(resolve => server.close(resolve)) };
}

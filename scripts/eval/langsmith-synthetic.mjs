import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { createLangSmithTracer, traceAgentCall, traceAgentStep } from '../../src/runtime/langsmith-tracing.ts';

const [mode, ...ids] = process.argv.slice(2);
const key = process.env.EVALUATION_LANGSMITH_API_KEY?.trim();
const project = process.env.EVALUATION_LANGSMITH_PROJECT;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/;
const names = ['evaluation', 'Investigate', 'coder', 'read-file'];

async function send(transport) {
  const pending = [];
  const accepted = new Map();
  const trace = createLangSmithTracer(
    process.env,
    transport
      ? request => {
          const body = request.clone().json();
          const response = transport(request);
          pending.push(
            Promise.all([body, response]).then(([run, result]) => {
              if (result.ok) accepted.set(run.name, run.id);
            }),
          );
          return response;
        }
      : {
          onAccepted: run => {
            accepted.set(run.name, run.id);
          },
        },
  );
  const completed = () => 'COMPLETED';
  await trace(
    () =>
      traceAgentStep(
        'Investigate',
        async () => {
          await traceAgentCall('coder', async () => ({ outcome: 'observed' }));
          await traceAgentCall('read-file', async () => ({}));
        },
        completed,
      ),
    completed,
  );
  if (transport) await Promise.allSettled(pending);
  else {
    const until = Date.now() + 2500;
    while (!names.every(name => accepted.has(name)) && Date.now() < until) await wait(10);
  }
  if (!names.every(name => accepted.has(name))) return false;
  console.log(names.map(name => accepted.get(name)).join(' '));
  return true;
}

async function read(resource, id) {
  try {
    const response = await fetch(`https://api.smith.langchain.com/${resource}/${id}`, { redirect: 'error', signal: AbortSignal.timeout(2000), headers: { 'x-api-key': key } });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const value = await response.json();
    return value?.id === id ? value : null;
  } catch {
    return null;
  }
}

async function retrieve() {
  const runs = await Promise.all(ids.map(id => read('runs', id)));
  const [root, step] = runs;
  const session = root?.session_id;
  const found = typeof session === 'string' && uuid.test(session) ? await read('sessions', session) : null;
  const retrieved = runs.every(Boolean);
  const matches = found?.name === project && runs.every(run => !run || run.session_id === session);
  const hierarchy =
    retrieved &&
    runs.every((run, index) => {
      const parent = [null, root, step, step][index];
      const prefix = parent ? `${parent.dotted_order}.` : '';
      if (typeof run.dotted_order !== 'string' || !run.dotted_order.startsWith(prefix)) return false;
      const segment = run.dotted_order.slice(prefix.length);
      return (
        run.name === names[index] &&
        run.run_type === ['chain', 'chain', 'llm', 'tool'][index] &&
        run.trace_id === root.id &&
        (run.parent_run_id ?? null) === (parent?.id ?? null) &&
        /^\d{8}T\d{12}Z$/.test(segment.slice(0, 22)) &&
        segment.slice(22) === run.id
      );
    });
  console.log(JSON.stringify({ retrieved, project: matches, hierarchy }));
  return retrieved && matches && hierarchy;
}

/** The injected transport is for the offline CLI fixture only; normal sends use the dedicated worker. */
export async function runSynthetic(transport) {
  process.exitCode = 1;
  if (process.env.EVALUATION_LANGSMITH_TRACING === 'true' && key && /^[!-~]+$/.test(key) && project && /^[A-Za-z0-9_-]{1,64}$/.test(project)) {
    if (mode === 'send' && !ids.length && (await send(transport))) process.exitCode = 0;
    if (mode === 'retrieve' && ids.length === 4 && ids.every(id => uuid.test(id)) && new Set(ids).size === 4 && (await retrieve())) process.exitCode = 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runSynthetic();

import { parentPort } from 'node:worker_threads';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { serveLangSmithWorker } from '../../../src/runtime/langsmith-worker.ts';

assert.deepEqual(Object.keys(process.env), []);
assert.deepEqual(process.execArgv, []);
let requests = 0;
const messages: Request[] = [];
let cleanupComplete = false;
// Both collector continuations exist before cancellation, with a scheduler relay between them.
const cancelled = Promise.withResolvers<undefined>();
const relayed = Promise.withResolvers<undefined>();
void cancelled.promise.then(async () => {
  await setImmediate();
  relayed.resolve(undefined);
});
void relayed.promise.then(() => {
  const until = performance.now() + 60;
  while (performance.now() < until) {
    /* Simulated collector CPU cleanup stays in this worker. */
  }
  cleanupComplete = true;
});
serveLangSmithWorker(async request => {
  messages.push(request);
  assert.ok(['fake', 'relay', 'failure', 'hang', 'crash', 'late'].includes(request.headers.get('x-api-key') ?? ''));
  assert.equal(request.redirect, 'error');
  assert.equal(new URL(request.url).origin, 'https://api.smith.langchain.com');
  if (request.method === 'POST') {
    assert.doesNotMatch(await request.text(), /protected/);
    requests++;
    const mode = request.headers.get('x-api-key');
    if (requests === 1) {
      if (mode === 'crash') process.exit(1);
      if (mode === 'failure') throw new Error('protected transport error');
      if (mode === 'hang' || mode === 'relay' || mode === 'late')
        return new Promise<Response>((resolve, reject) => {
          request.signal.addEventListener(
            'abort',
            () => {
              cancelled.resolve(undefined);
              if (mode === 'late') void setImmediate().then(() => resolve(new Response()));
              else reject(request.signal.reason);
            },
            { once: true },
          );
        });
    }
    return new Response();
  }
  if (request.headers.get('x-api-key') === 'relay') assert.equal(cleanupComplete, true);
  const id = new URL(request.url).pathname.split('/').at(-1);
  return Response.json({ id, app_path: `/o/${id}/projects/p/${id}/r/${id}` });
});

parentPort?.postMessage('ready');

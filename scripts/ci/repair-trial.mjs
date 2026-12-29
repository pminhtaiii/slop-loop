// Controlled worker-lifecycle measurement. Exercises the actual route helper, never dispatches an agent.
import { Worker, workerData, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { recommend } from '../agents/skill-route.mjs';

if (workerData === 'route-trial') {
  parentPort.on('message', prompt => parentPort.postMessage(recommend(prompt)));
}

async function arm(reuse) {
  const start = performance.now();
  const workers = [];
  let calls = 0,
    rework = 0;
  function launch() {
    const worker = new Worker(new URL(import.meta.url), { workerData: 'route-trial', execArgv: [] });
    workers.push(worker);
    return worker;
  }
  async function ask(worker, prompt) {
    calls++;
    const result = once(worker, 'message');
    worker.postMessage(prompt);
    return (await result)[0];
  }
  try {
    const first = launch();
    let route = await ask(first, 'implement the change');
    if (route.name !== 'build-spec') {
      rework++;
      route = await ask(reuse ? first : launch(), 'implement feature 008');
    }
    return {
      seconds: (performance.now() - start) / 1000,
      workers: workers.length,
      calls,
      rework,
      compactions: 0,
      defects: Number(route.name !== 'build-spec'),
      missedGates: Number(route.action !== 'route'),
    };
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
}

export async function trial(count = 4) {
  const pairs = [];
  for (let i = 0; i < count; i++) {
    const row = { task: 'bounded-fix', fixture: 'legacy-route-' + i };
    for (const reuse of i % 2 ? [true, false] : [false, true]) row[reuse ? 'reuse' : 'fresh'] = await arm(reuse);
    pairs.push(row);
  }
  return pairs;
}

if (import.meta.main) console.log(JSON.stringify({ pairs: await trial() }));

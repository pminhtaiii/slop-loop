// Print public selections from the same durable reader used by Studio. Never seed or dispatch.
import { readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createReviewHost } from '../src/runtime/studio-review-host.ts';

const [storeRoot = '.slop-loop/store', selected] = process.argv.slice(2);
const root = resolve(storeRoot);
const host = createReviewHost({ storeRoot: root });
const ids = selected
  ? [selected]
  : await readdir(join(root, 'claims')).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
let ready = 0;
for (const taskId of ids) {
  let state;
  try {
    state = await host.current(taskId);
  } catch {
    // A corrupt or unavailable owner is not a demo-ready selection. Do not expose private diagnostics.
    state = null;
  }
  if (state) {
    console.log(JSON.stringify({ taskId, version: state.version, status: state.review?.status }));
    ready++;
  }
}
if (!ready) {
  console.error('NO_ADMITTED_COMPLETED_REVIEW: no current owner-acknowledged review is available in this store.');
  process.exitCode = 2;
}

// Read a retained local log without forwarding command output or secrets by default.
import { createReadStream, realpathSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

export async function summarize(lines, { candidate, previous, exit, evidence, errorsOnly, verbose }) {
  const hash = createHash('sha256').update(JSON.stringify([candidate, exit, evidence]));
  const blockers = {};
  const samples = [];
  let count = 0;
  for await (const line of lines) {
    hash.update(line).update('\n');
    count++;
    const kind = /\b(stale|missing|blocked|fatal|error|failed|failure|timeout|timed out|conflict|pending)\b/i.exec(line)?.[1].toLowerCase();
    if (kind) blockers[kind] = (blockers[kind] ?? 0) + 1;
    if ((kind || (!errorsOnly && verbose)) && samples.length < (verbose ? 40 : 6)) samples.push([count, kind ?? 'output']);
  }
  const digest = hash.digest('hex');
  const changed = previous !== digest;
  const outcome = exit !== 0 ? 'failed' : Object.keys(blockers).length ? 'inspect' : 'command passed';
  return {
    outcome,
    changed,
    blockers,
    next: outcome === 'command passed' ? 'verify criteria' : 'inspect local evidence',
    evidence,
    digest,
    samples: changed ? samples : [],
    omittedLines: count - (changed ? samples.length : 0),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values: v } = parseArgs({
    options: {
      file: { type: 'string' },
      candidate: { type: 'string' },
      previous: { type: 'string' },
      exit: { type: 'string' },
      'errors-only': { type: 'boolean' },
      verbose: { type: 'boolean' },
      full: { type: 'boolean' },
    },
  });
  if (!v.file || !v.candidate || !/^\d{1,3}$/.test(v.exit) || Number(v.exit) > 255) throw new Error('Supply --file .agent-work/... --candidate <id> --exit <observed 0-255>');
  const file = realpathSync(v.file);
  const evidence = relative(resolve('.agent-work'), file);
  if (isAbsolute(evidence) || evidence.startsWith('..')) throw new Error('Use a local managed log.');
  if (v.full) createReadStream(file).pipe(process.stdout);
  else {
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    console.log(JSON.stringify(await summarize(lines, { ...v, evidence, exit: Number(v.exit), errorsOnly: v['errors-only'] })));
  }
  process.exitCode = Number(v.exit);
}

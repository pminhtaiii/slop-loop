/** Read the retained JUnit artifacts. Never execute artifact contents or print raw test names. */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

function category(message) {
  if (!message || message === 'true') return 'unexplained';
  if (/symlink|symbolic link|directory link/i.test(message)) return 'link permissions';
  if (/docker/i.test(message)) return 'Docker required';
  if (/linux|windows|posix|platform/i.test(message)) return 'platform constraint';
  if (/credential|provider|API key|live/i.test(message)) return 'provider prerequisite';
  return 'other stated reason (redacted)';
}
export function skipReport(current, base) {
  const remaining = new Map();
  const key = row => JSON.stringify([row.name, row.message]);
  for (const row of base ?? []) remaining.set(key(row), (remaining.get(key(row)) ?? 0) + 1);
  let count = 0;
  const lines = current.map(row => {
    const k = key(row),
      known = remaining.get(k) > 0;
    if (known) remaining.set(k, remaining.get(k) - 1);
    const reason = category(row.message);
    if (base && !known && reason === 'unexplained') count++;
    return '- ' + createHash('sha256').update(row.name).digest('hex').slice(0, 12) + ' · ' + reason + ' · ' + (!base ? 'uncompared' : known ? 'existing' : 'new or changed');
  });
  return [current.length + ' skips · ' + (base ? count + ' new unexplained' : 'base unavailable'), ...lines].join('\n') + '\n';
}

const api = path => execFileSync('gh', ['api', 'repos/' + process.env.GITHUB_REPOSITORY + '/actions/' + path], { maxBuffer: 16 * 1024 * 1024, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
const query = path => JSON.parse(api(path).toString());
export function readSkips(archive, file) {
  // The hosted Ubuntu runner has Python. Bound decompression and read only the named report in memory.
  return JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        '-c',
        [
          'import io,json,sys,zipfile,xml.etree.ElementTree as ET',
          'z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))',
          'assert z.namelist()==[sys.argv[1]] and z.infolist()[0].file_size < 32000000',
          'data=z.read(sys.argv[1])',
          'assert b"<!DOCTYPE" not in data and b"<!ENTITY" not in data',
          'tests=list(ET.fromstring(data).iter("testcase"))',
          'assert tests',
          'print(json.dumps([dict(name=t.attrib["name"],message=s.get("message")) for t in tests for s in t.findall("skipped")]))',
        ].join('\n'),
        file,
      ],
      { input: archive, env: { PATH: process.env.PATH }, timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'] },
    ).toString(),
  );
}

async function results(pr, lane, base) {
  const event = base ? 'push' : 'pull_request',
    sha = base ? pr.base.sha : pr.head.sha;
  const path = 'workflows/' + lane + '-checks.yml/runs?event=' + event + '&head_sha=' + sha + '&per_page=100';
  const deadline = Date.now() + 35 * 60_000;
  do {
    const run = query(path).workflow_runs.find(
      r =>
        r.head_sha === sha &&
        r.event === event &&
        (base ? r.head_branch === pr.base.ref : r.pull_requests?.some(link => link.number === pr.number && link.base.sha === pr.base.sha && link.head.sha === sha)),
    );
    if (run?.status === 'completed') {
      const name = (lane === 'runtime' ? 'runtime' : 'contributor-tooling') + '-results-ubuntu-latest';
      const found = query('runs/' + run.id + '/artifacts?per_page=100').artifacts.filter(
        a => a.name === name && !a.expired && a.workflow_run?.id === run.id && a.workflow_run.head_sha === sha && Date.parse(a.created_at) >= Date.parse(run.run_started_at),
      );
      if (!found.length && base) return null;
      assert.equal(found.length, 1, 'Missing or ambiguous ' + lane + ' skip evidence');
      return readSkips(api('artifacts/' + found[0].id + '/zip'), lane + '-test-results.xml');
    }
    if (base) return null;
    await delay(30000);
  } while (Date.now() < deadline);
  throw Error(lane + ' results not ready');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  await Promise.all(
    ['runtime', 'contributor'].map(async lane => {
      const current = await results(pr, lane, false);
      const base = await results(pr, lane, true);
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### ' + lane + ' · ' + pr.head.sha + ' vs ' + pr.base.sha + '\n' + skipReport(current, base));
    }),
  );
}

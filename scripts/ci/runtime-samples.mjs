// Read pinned PR event runs and every attempt via gh. No writes, workflow dispatch or policy changes.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { POLICIES } from './required-checks.mjs';
import { report } from './runtime-timing.mjs';

const baseline = {
  repo: 'pminhtaiii/slop-loop',
  pr: 753,
  head: '9e03a9d2349a4345651666f2b953d1b18fb7c7bc',
  event: '2027-01-01T17:43:08Z',
  cohort: 'full',
  runs: [53175115205, 53175115122, 53175115127, 53175115119, 53175115264, 53175115142, 53175115105, 53175115226, 53175115165],
  studio: [],
  journeys: false,
  shadow: [],
};
const journeys = ['e2e-core', 'e2e-integration', 'e2e-additional', 'e2e-skips'];
const standard = [...POLICIES['ci-v5'].required, 'contributor-tooling-tests', 'e2e-policy', ...['answers', 'recovery', 'repair', 'restart', 'revision'].map(name => 'assurance-' + name)];

async function github(path) {
  const { stdout } = await promisify(execFile)('gh', ['api', '--method', 'GET', '--paginate', '--slurp', path], { timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

/** Use reviewer-supplied event pins and Studio applicability. Preserve partial evidence on API failure. */
export async function collect(input, read = github) {
  const { repo, pr, head, event, cohort, runs, studio, shadow } = input;
  const shared = [...standard, ...studio, ...(input.journeys ? journeys : [])];
  const names = [...shared, 'build', 'runtime-tests', ...shadow];
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repo) ||
    !Number.isSafeInteger(pr) ||
    pr < 1 ||
    !/^[a-f0-9]{40}$/.test(head) ||
    !['full', 'prose'].includes(cohort) ||
    typeof input.journeys !== 'boolean' ||
    !runs.length ||
    !runs.every(Number.isSafeInteger) ||
    new Set(runs).size !== runs.length ||
    new Set(names).size !== names.length ||
    !names.every(name => typeof name === 'string' && name.length) ||
    (event != null && !Number.isFinite(Date.parse(event)))
  )
    throw new Error('Invalid timing enrollment');
  const sample = { repo, pr, head, event, cohort, shared, shadow, jobs: [], created: [], errors: [], excluded: [] };
  const api = 'repos/' + repo;
  let index;
  try {
    index = (await read(api + '/actions/runs?head_sha=' + head + '&per_page=100')).flatMap(page => page.workflow_runs);
    sample.excluded = index.filter(run => !runs.includes(run.id)).map(run => run.id);
    // GitHub can omit pull_requests after merge. Require a matching PR branch, repository and SHA then.
    if (index.some(run => runs.includes(run.id) && !run.pull_requests?.length)) {
      const [pull] = await read(api + '/pulls/' + pr);
      if (
        pull.head.sha !== head ||
        index.some(run => runs.includes(run.id) && !run.pull_requests?.length && (run.head_branch !== pull.head.ref || run.head_repository?.full_name !== pull.head.repo.full_name))
      ) {
        sample.errors.push('Cannot bind PR head');
        return sample;
      }
    }
  } catch {
    sample.errors.push('GitHub API unavailable for PR or workflow runs');
    return sample;
  }
  await Promise.all(
    runs.map(async id => {
      const matches = index.filter(run => run.id === id);
      const [run] = matches;
      if (
        matches.length !== 1 ||
        run.repository?.full_name !== repo ||
        run.head_sha !== head ||
        run.event !== 'pull_request' ||
        (run.pull_requests?.length && !run.pull_requests.some(pull => pull.number === pr)) ||
        !Number.isSafeInteger(run.run_attempt) ||
        run.run_attempt < 1
      ) {
        sample.errors.push('Missing, duplicate or unrelated run ' + id);
        return;
      }
      sample.created.push(run.created_at);
      for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
        const path = '/actions/runs/' + id + '/attempts/' + attempt;
        try {
          const jobs = (await read(api + path + '/jobs?per_page=100')).flatMap(page => page.jobs);
          if (!jobs.length) sample.errors.push('Empty attempt ' + path);
          for (const job of jobs) {
            const { name, created_at, started_at, completed_at, conclusion, run_attempt } = job;
            if (job.run_id !== id || job.head_sha !== head || run_attempt !== attempt) {
              sample.errors.push('Unrelated job ' + path);
              continue;
            }
            if (!names.includes(name) && !(journeys.includes(name) && conclusion === 'skipped')) sample.errors.push('Unclassified job ' + name);
            const step = job.steps?.find(item => item.name === 'Run the complete emitted runtime inventory');
            sample.jobs.push({
              name,
              created_at,
              started_at,
              completed_at,
              conclusion,
              run_attempt,
              link: 'https://github.com/' + repo + path,
              runtimeCommand: step && { start: step.started_at, end: step.completed_at },
            });
          }
        } catch {
          sample.errors.push('GitHub jobs unavailable ' + path);
        }
      }
    }),
  );
  sample.jobs.sort((a, b) => a.name.localeCompare(b.name) || a.run_attempt - b.run_attempt);
  return sample;
}

if (import.meta.main) {
  const file = process.argv[2];
  const enrollments = file ? JSON.parse(readFileSync(file, 'utf8')) : [baseline];
  const samples = [];
  for (const enrollment of enrollments) samples.push(await collect(enrollment));
  const result = report(samples);
  console.log(JSON.stringify(result, null, 2));
  if (result.heads.some(head => head.actual.runnerMinutes === null)) process.exitCode = 1;
}

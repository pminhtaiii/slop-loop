import { exercise } from './harness-subject.mjs';
import { cases, replay, compare } from './profile-replay.mjs';
// Local, report-only evaluation. Missing behavioral observations stay unsupported.
import { readFileSync } from 'node:fs';
import { recommend, discover, routes } from '../agents/skill-route.mjs';
import { scenarios, judge, prompts } from './harness-scenarios.mjs';

const controlled = exercise();
const traces = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '')) : {};
const descriptions = routes.map(([name]) => discover('.', name));
const routing = prompts.map(([prompt, expected]) => {
  const { name, action } = recommend(prompt);
  return { prompt, expected, status: action === 'unsupported' ? action : name === expected ? 'passed' : 'failed' };
});
console.log(
  JSON.stringify({
    profiles: compare(traces.pairs ?? []),
    rehearsal: cases.map(row => [replay(row), replay(row, true)].map(({ task, workers, steps, rework }) => ({ task, workers, steps: steps.length, rework }))),
    descriptionChars: descriptions.reduce((sum, item) => sum + (item?.description.length ?? 0), 0),
    missingSkills: routes.filter((_, i) => !descriptions[i]).map(([name]) => name),
    correct: routing.filter(item => item.status === 'passed').length,
    total: routing.length,
    mismatches: routing.filter(item => item.status !== 'passed'),
    controlled: scenarios.map(scenario => judge(scenario, controlled[scenario[0]])),
    observations: scenarios.map(scenario => judge(scenario, traces[scenario[0]])),
  }),
);

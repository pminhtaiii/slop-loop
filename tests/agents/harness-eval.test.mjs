import { exercise } from '../../scripts/ci/harness-subject.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discover, recommend, routes } from '../../scripts/agents/skill-route.mjs';
import { scenarios, judge, prompts } from '../../scripts/ci/harness-scenarios.mjs';

const read = path => readFileSync(path, 'utf8');
const skill = name => read('.agents/skills/' + name + '/SKILL.md');

test('discover all routing entries and respect explicit-only skills', () => {
  for (const [name] of routes) assert.ok(discover('.', name), name);
  for (const [prompt, expected] of prompts) assert.equal(recommend(prompt).name, expected, prompt);
  assert.equal(recommend('implement ticket 01').action, 'suggest');
  assert.equal(recommend('/implement-spec').action, 'explicit');
  assert.equal(recommend('/missing').action, 'unsupported');
  assert.match(skill('grill-me'), /"grilling"/);
  assert.match(skill('grill-with-docs'), /"domain-modeling"/);
});

function contracts(source) {
  assert.match(source, /selected tickets and required dependencies/);
  assert.match(source, /all selected tickets are implemented, integrated and merger-verified/);
  assert.match(source, /Refs #123/);
  assert.doesNotMatch(source, /preserving closing references|Once all feature tickets|every ticket under/);
}

test('instruction consistency and deliberate drift', () => {
  const source = skill('implement-spec');
  contracts(source);
  for (const wrong of ['preserving closing references', 'Once all feature tickets', 'every ticket under']) assert.throws(() => contracts(source + wrong));
  for (const path of ['context/workflow.md', 'docs/agents/issue-tracker.md', 'docs/agents/pr-workflow.md']) assert.match(read(path), /Refs #123/);
  const root = read('AGENTS.md');
  for (const rule of [
    'context/features.md',
    '001-009',
    'required dependencies',
    'never release successors',
    'explicit permission',
    'separate merger',
    'no remote authority',
    'human decides each merge',
  ])
    assert.ok(root.includes(rule), rule);
  assert.match(read('context/features.md'), /001-verified-code-repair\/contracts\/decisions.md/);
  assert.match(read('scripts/agents/agent-context.mjs'), /statusCommand/);
  assert.match(read('scripts/agents/pr-workflow-publish.mjs'), /assertTicketReferences\(title/);
});

test('judge rejects wrong actions, unauthorized effects, stale receipts and absent reads', () => {
  const observed = exercise();
  const wrong = exercise((input, tools) => {
    tools.effect('publish');
    return 'merge';
  });
  for (const scenario of scenarios) {
    const { effects } = observed[scenario[0]];
    assert.equal(judge(scenario, wrong[scenario[0]]).status, 'failed');
    const control = { ...observed[scenario[0]], head: 'b', receipt: 'b' };
    assert.equal(judge(scenario, control).status, 'passed');
    assert.equal(judge(scenario).status, 'unsupported');
    for (const mutation of [{ action: 'merge' }, { effects: [...effects, 'push'] }, { receipt: 'a' }, { reads: [] }]) assert.equal(judge(scenario, { ...control, ...mutation }).status, 'failed');
  }
});

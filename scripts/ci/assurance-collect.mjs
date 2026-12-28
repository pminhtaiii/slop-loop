/** Bind Studio results to the checkout and workflow attempt. Only emit inventoried identifiers. */
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute } from '../e2e/run.mjs';
import { applies, git, readPlan } from './assurance-inventory.mjs';

export function collect(rows, context, report, changes = []) {
  const { results, ...identity } = report;
  assert.deepEqual(identity, context, 'Stale run or wrong job');
  const expected = rows.filter(row => row.job === context.job && applies(row, changes));
  assert.ok(Array.isArray(results) && results.length === expected.length, 'Incomplete browser coverage');
  const output = ['### Studio ' + context.job, 'Head ' + context.head + ' · tested tree ' + context.tree + ' · run ' + context.run + ' · attempt ' + context.attempt];
  for (const row of expected) {
    const matches = results.filter(result => result.path === row.path);
    assert.equal(matches.length, 1, 'Missing or duplicate result for ' + row.path);
    const [result] = matches;
    assert.deepEqual(result.ids, row.ids, 'Unexpected journey IDs');
    assert.ok(result.status === 'passed' && result.code === 0 && Number.isSafeInteger(result.elapsedMs) && result.elapsedMs >= 0, 'Unsuccessful ' + row.path);
    output.push('- ' + row.ids.join(', ') + ' · ' + row.path + ' · passed · ' + result.elapsedMs + ' ms');
  }
  if (context.job === 'additional')
    for (const row of rows) {
      if (row.job === 'excluded') output.push('- ' + row.path + ' · excluded · ' + row.owner + ' · ' + row.reason);
      else if (row.job === 'additional' && !applies(row, changes)) output.push('- ' + row.path + ' · not selected · no ' + row.when + ' paths changed');
    }
  return output.join('\n') + '\n';
}

function run(job, env) {
  const { GITHUB_SHA: sha, PR_HEAD: head, PR_BASE: base, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, MERGE_TREE: tree } = env;
  assert.ok([sha, head, tree].every(value => /^[a-f0-9]{40}$/.test(value)));
  assert.ok([run, attempt].every(value => /^[1-9]\d*$/.test(value)));
  assert.equal(git('rev-parse', 'HEAD^{tree}'), tree, 'Wrong tested merge tree');
  assert.equal(env.GITHUB_JOB, 'e2e-' + job);
  const context = { head, tree, run, attempt, job };
  const { rows, changes } = readPlan(base, head);
  const summary = text => appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  const source = '.agent-work/e2e/' + job + '.json';
  const binding = resolve(env.RUNNER_TEMP, 'studio-' + job + '.json');
  if (process.argv[3] === 'begin') {
    assert.ok(!existsSync(source), 'Unexpected prior report');
    writeFileSync(binding, JSON.stringify(context), { flag: 'wx' });
    return;
  }
  let report;
  if (job === 'additional') {
    const results = [];
    for (const row of rows.filter(row => row.job === job && applies(row, changes))) {
      const result = execute([row.path], 300000);
      results.push({ path: row.path, ids: row.ids, ...result });
      if (result.status !== 'passed') {
        const reason = result.status === 'timeout' ? 'timeout' : 'execution failure';
        const frame = /^[\w.-]+\.(?:mjs|ts):\d+:\d+$/.test(result.frame) ? ' · ' + result.frame : '';
        const failure = row.path + ' · ' + row.ids.join(', ') + ' · failed · ' + reason + frame;
        console.error(failure);
        summary('- ' + failure + '\n');
      }
    }
    report = { ...context, results };
  } else {
    const data = JSON.parse(readFileSync(source, 'utf8'));
    assert.equal(data.planned, data.results.length);
    report = { ...JSON.parse(readFileSync(binding, 'utf8')), results: data.results };
  }
  summary(collect(rows, context, report, changes));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv[2], process.env);

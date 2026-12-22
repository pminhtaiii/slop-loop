import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHunks, parseSections } from '../../../src/runtime/real-tier-patch-diff.ts';
import { parseCoderProposal } from '../../../src/uc03/agent-proposal.ts';
import { failureSummary } from '../../../src/uc03/graph-diagnostics.ts';

const source = '    def divide(self, a, b):\n        return a / b\n';
const guard = "        if b == 0:\n            raise CalculationError('Cannot divide by zero')\n";
const diff = [
  '--- a/src/calculator.py',
  '+++ b/src/calculator.py',
  '@@ -1,2 +1,4 @@ divide',
  '     def divide(self, a, b):',
  '+        if b == 0:',
  "+            raise CalculationError('Cannot divide by zero')",
  '         return a / b',
  '',
].join('\n');

function parse(value: string) {
  return parseCoderProposal(JSON.stringify({ kind: 'propose-patch', proposalId: 'p-1', diff: value, targetPaths: ['src/calculator.py'], approvedPlanRef: 'plan-1' }));
}

test('Calculator patch reaches the receiver with exact counts and still checks source bytes', () => {
  for (const counts of ['-1,2 +1,4', '-1,7 +1,9', '-1,1 +1,3']) {
    const result = parse(diff.replace('-1,2 +1,4', counts));
    assert.ok(result.ok && result.value.kind === 'propose-patch');
    assert.equal(result.value.diff, diff);
    const section = parseSections(result.value.diff)?.[0];
    assert.ok(section);
    assert.equal(applyHunks(source, section.hunks), source.replace('        return', guard + '        return'));
    assert.throws(() => applyHunks('stale\n', section.hunks));
  }
});

test('recount preserves line endings and a missing final newline through application', () => {
  for (const eol of ['\n', '\r\n']) {
    const expected = (diff + '\\ No newline at end of file\n').replaceAll('\n', eol);
    for (const patch of [expected, expected.replace('-1,2', '-1,9')]) {
      const result = parse(patch);
      assert.ok(result.ok && result.value.kind === 'propose-patch');
      assert.equal(result.value.diff, expected);
      const section = parseSections(result.value.diff)?.[0];
      assert.ok(section);
      const input = source.trimEnd().replaceAll('\n', eol);
      assert.equal(applyHunks(input, section.hunks), input.replace('        return', guard.replaceAll('\n', eol) + '        return'));
    }
    assert.equal(parse(expected.replace('No newline', 'Invalid')).ok, false);
  }
});

test('a second hunk needs its own numeric header', () => {
  assert.ok(parse(diff + '@@ -6 +8 @@\n-old\n+new\n').ok);
  assert.equal(parse(diff + '@@ missing @@\n+ignored\n').ok, false);
  assert.equal(parse(diff + 'PRIVATE_MARKER\n').ok, false);
});

test('ambiguous patches fail with safe format guidance', () => {
  for (const bad of [diff.replace('@@ -1,2 +1,4 @@', '@@'), diff.replace('+        if', 'PRIVATE_MARKER'), diff.replace('-1,2', '-1,9') + diff]) {
    const result = parse(bad);
    assert.ok(!result.ok);
    const summary = failureSummary('Patch', ['REAL_PROFILE_GENERATION_INVALID: PROPOSAL_INVALID:' + result.errors[0]?.code]);
    assert.match(summary, bad.includes('@@ divide') && !bad.includes('@@ -') ? /numeric hunk header/ : /line prefixes/);
    assert.doesNotMatch(summary, /PRIVATE_MARKER/);
  }
});

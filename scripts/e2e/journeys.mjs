/** Each browser entry names a visible checkpoint. Owner probes supplement browser coverage. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
export const root = resolve(import.meta.dirname, '../..');
const legacy = 'tests/runtime/integration/';
const row = (tier, path, ids, anchor) => ({ tier, path, ids: ids.split(' '), anchor });
const core = (name, ids, anchor) => row('core', 'tests/e2e/' + name + '.browser.mjs', ids, anchor);
const browser = (name, ids, anchor) => row('integration', legacy + name + '.browser.mjs', ids, anchor);
const probe = (name, ids, anchor) => row('integration', 'tests/runtime/' + name + '.test.ts', ids, anchor);
export const inventory = [
  core('pricing', 'E01 E05 E06 E12 E13', 'Repository answer'),
  core('access', 'E02 E03', 'valueMissing'),
  core('missing', 'E15', 'Unsupported answer'),
  core('untrusted', 'E35', 'Disclosure denied'),
  core('conflict', 'E10', 'Assessment unavailable'),
  core('outage', 'E16 E34', 'Decision unavailable'),
  row('core', legacy + 'issue-import.browser.mjs', 'E04 E05 E11 E35', 'Discussion incomplete.'),
  row('core', legacy + 'issue-answer.browser.mjs', 'E03 E12 E16', 'Cancelled.'),
  row('core', legacy + 'issue-ambiguity.browser.mjs', 'E08 E09', 'cited partial answer'),
  browser('issue-repair', 'E07 E18 E19 E20 E25 E31', 'Review accepted'),
  browser('issue-replay', 'E06 E07 E08 E09 E10 E34', 'falseRepairs'),
  browser('studio-questions-repair', 'E03 E14 E16', 'Recover this turn'),
  browser('studio-intake', 'E17 E18 E19 E20 E21 E22 E24 E26 E30', 'Failing check:'),
  browser('studio-decisions', 'E21 E28 E29', 'Invalid request version'),
  browser('studio-outcome', 'E23 E25 E33', 'Cleared by newer patch'),
  browser('studio-targets', 'E04', 'keyboard selection'),
  browser('studio-reconnect', 'E26 E27 E30', 'Confirmed outcome: completed.'),
  browser('studio-conversation', 'E31 E32', 'Changes requested'),
  browser('pilot-verification', 'E25 E33', 'stale receipt'),
  probe('integration/issue-import', 'E02 E04 E11', 'denial and hung reads'),
  probe('integration/studio-targets', 'E04', 'forged, foreign and expired'),
  probe('integration/question-conversation', 'E14 E15', 'semantic follow-ups'),
  probe('integration/issue-repair', 'E21 E24 E25 E29 E33 E35', 'duplicate starts and rejected approvals'),
  probe('integration/issue-replay', 'E34', 'unknown and late charges'),
  probe('integration/interrupted-provider-recovery-restart', 'E30', 'lost committed reply'),
  probe('unit/uc03-graph', 'E22 E32', ['Verification failure: routes to Repair', 'material replan retains baseline', 'post-review accounting survives']),
  probe('unit/uc03-repair', 'E23', 'exhausted tokens or cost budget'),
];

export function select(args, rows = inventory) {
  const approved = Array.from({ length: 35 }, (_, i) => 'E' + String(i + 1).padStart(2, '0'));
  for (const entry of rows) {
    const source = readFileSync(resolve(root, entry.path), 'utf8');
    if (!entry.ids.length || entry.ids.some(id => !approved.includes(id)) || ![entry.anchor].flat().every(a => a && source.includes(a)))
      throw Error('Invalid evidence for ' + entry.ids.join(',') + ' in ' + entry.path);
  }
  for (const id of approved) if (!rows.some(row => row.path.endsWith('.browser.mjs') && row.ids.includes(id))) throw Error('Missing browser evidence for ' + id);
  if (!args.length) return rows;
  const [kind, value] = args;
  if (args.length === 2) {
    if (kind === '--focus' && approved.includes(value)) return rows.filter(r => r.ids.includes(value));
    if (kind === '--tier' && ['core', 'integration', 'smoke'].includes(value)) return rows.filter(r => (value === 'smoke' ? r.path === 'tests/e2e/pricing.browser.mjs' : r.tier === value));
  }
  throw Error('Expected --tier core|integration|smoke or --focus E01 through E35');
}

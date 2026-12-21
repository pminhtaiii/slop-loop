/** Match store.py's four-file pin, including CRLF normalization and Python JSON spacing. */
import { createHash } from 'node:crypto';
import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';

const files = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
export function matchesStore(source: string, revision: string): boolean {
  return pinnedSources(source, revision) !== false;
}

/** Public reproduction only. The private grader is never mounted in the repair workspace. */
export const checkoutChecks = [
  'from orders import Store',
  'from test_store import test_quote, test_regular_orders',
  '',
  '',
  'def test_discount():',
  '    assert Store().checkout([500, 500], "SAVE10") == 900',
  '',
].join('\n');

/** Only the operator's execution copy can carry the additional, byte-pinned pytest file. */
export function matchesRepairStore(source: string, revision: string): boolean {
  const tests = join(source, 'tests');
  if (!lstatSync(tests, { throwIfNoEntry: false })) return matchesStore(source, revision);
  if (!pinnedSources(source, revision, true) || !lstatSync(tests).isDirectory() || realpathSync.native(tests) !== resolve(tests)) return false;
  const dir = opendirSync(tests);
  try {
    if (dir.readSync()?.name !== 'test_checkout.py' || dir.readSync()) return false;
    const path = join(tests, 'test_checkout.py');
    const stat = lstatSync(path);
    return stat.isFile() && stat.nlink === 1 && stat.size === Buffer.byteLength(checkoutChecks) && readFileSync(path).equals(Buffer.from(checkoutChecks));
  } finally {
    dir.closeSync();
  }
}

function pinnedSources(source: string, revision: string, withChecks = false): string[] | false {
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || resolve(source) !== realpathSync.native(source)) return false;
  const directory = opendirSync(source);
  try {
    const expected = new Set(files);
    if (withChecks) expected.add('tests');
    while (expected.size) if (!expected.delete(directory.readSync()?.name ?? '')) return false;
    if (directory.readSync()) return false;
  } finally {
    directory.closeSync();
  }
  const entries: string[] = [];
  const sources: string[] = [];
  for (const name of files) {
    const path = join(source, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1 || info.size > 4096) return false;
    const bytes = readFileSync(path);
    if (bytes.length > 4096 || bytes.some(b => b > 127)) return false;
    const text = bytes.toString('ascii').replaceAll('\r\n', '\n');
    entries.push(JSON.stringify(name) + ': ' + JSON.stringify(text));
    if (!name.startsWith('test_')) sources.push(text);
  }
  const digest = createHash('sha256')
    .update('{' + entries.join(', ') + '}')
    .digest('hex');
  return digest === revision ? sources : false;
}

/** Navigation hints only. Read public names from the same bytes that passed the store pin. */
export function storeHelpers(source: string, revision: string): readonly string[] | undefined {
  const sources = pinnedSources(source, revision);
  if (!sources || sources.some(text => containsProtectedContent(text))) return;
  const names = new Set<string>();
  for (const text of sources) {
    for (const match of text.matchAll(/^[ \t]*def[ \t]+([a-zA-Z]\w{0,63})[ \t]*\(/gmu)) {
      if (match[1]) names.add(match[1]);
    }
  }
  return [...names].sort();
}

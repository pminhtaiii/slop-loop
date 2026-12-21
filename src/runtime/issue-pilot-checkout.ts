/** Match store.py's four-file pin, including CRLF normalization and Python JSON spacing. */
import { createHash } from 'node:crypto';
import { lstatSync, opendirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

const files = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
export function matchesStore(source: string, revision: string): boolean {
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || resolve(source) !== realpathSync.native(source)) return false;
  const directory = opendirSync(source);
  try {
    const expected = new Set(files);
    while (expected.size) if (!expected.delete(directory.readSync()?.name ?? '')) return false;
    if (directory.readSync()) return false;
  } finally {
    directory.closeSync();
  }
  const entries: string[] = [];
  for (const name of files) {
    const path = join(source, name);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1 || info.size > 4096) return false;
    const bytes = readFileSync(path);
    if (bytes.length > 4096 || bytes.some(b => b > 127)) return false;
    entries.push(JSON.stringify(name) + ': ' + JSON.stringify(bytes.toString('ascii').replaceAll('\r\n', '\n')));
  }
  return (
    createHash('sha256')
      .update('{' + entries.join(', ') + '}')
      .digest('hex') === revision
  );
}

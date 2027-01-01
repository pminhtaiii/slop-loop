/** Offline reproduction of the ticket 05 review order. Never selects tests for execution. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Rank extracted unit cases by aggregate work. Case ordinals within each file follow report order. */
export function rankUnit(cases) {
  const files = new Map();
  for (const { file, name, seconds } of cases) {
    const row = files.get(file) ?? { file, seconds: 0, names: [] };
    row.seconds += seconds;
    row.names.push(name);
    files.set(file, row);
  }
  return [...files.values()].sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file)).slice(0, 10);
}

if (import.meta.main) {
  const report = readFileSync(process.argv[2]);
  if (createHash('sha256').update(report).digest('hex') !== 'b55fe2004864fc51e927c833185e923e8f03c6d8eee6792a563fdb3c6dfe6061') throw new Error('Expected JUnit from run 53175115165');

  const extract = `
import json, sys, xml.etree.ElementTree as ET
root = ET.fromstring(sys.stdin.buffer.read())
cases = []
for item in root.iter('testcase'):
    file = item.attrib['file'].partition('/dist/tests/runtime/unit/')[2]
    if file:
        cases.append(dict(file=file, name=item.attrib['name'], seconds=float(item.attrib['time'])))
print(json.dumps(cases))
`;
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const cases = JSON.parse(execFileSync(python, ['-I', '-c', extract], { input: report, encoding: 'utf8', windowsHide: true }));
  if (cases.length !== 2537) throw new Error('Incomplete unit inventory');
  console.log(JSON.stringify(rankUnit(cases), null, 2));
}

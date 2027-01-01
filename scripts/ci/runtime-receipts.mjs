// Reconcile the pilot's independent job outcomes, observed execution and Node JUnit.
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { assignments, verifiedPlan, workerMatrix } from './runtime-worker.mjs';

// Node has no built-in XML parser. Ubuntu runners provide Python's standard library.
function junit(xml) {
  const result = spawnSync(
    process.platform === 'win32' ? 'python' : 'python3',
    [
      '-I',
      '-c',
      `
import json,sys,xml.etree.ElementTree as ET
root=ET.fromstring(sys.stdin.buffer.read())
assert root.tag=="testsuites"
cases=[]
skips=[]
files=set()
for item in root.iter():
    assert item.tag in ("testsuites","testsuite","testcase","skipped")
    if item.tag=="testcase":
        path=item.attrib["file"].replace(chr(92),"/")
        marker="dist/tests/runtime/"
        if "/"+marker in path: path=marker+path.rsplit("/"+marker,1)[1]
        files.add(path)
        name=(path[len(marker):] if path.startswith(marker) else path)+" :: "+item.attrib["name"]
        assert name
        cases.append(name)
        if item.find("skipped") is not None: skips.append(name)
print(json.dumps(dict(cases=cases,skips=skips,files=list(files))))
`,
    ],
    { input: xml, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

/** Recompute all assignments, including empties. Refuse partial reruns and failed siblings. */
export function verifyReports(plan, reports, result) {
  const groups = assignments(plan);
  assert.equal(reports.length, groups.length, 'unexpected worker receipt count');
  const cases = [],
    skips = [];
  for (const [index, files] of groups.entries()) {
    try {
      const { receipt, xml } = reports[index];
      const reportHash = createHash('sha256').update(xml).digest('hex');
      assert.deepEqual(receipt, { ...plan, index, files, completed: files.toSorted(), status: 0, reportHash });
      if (!files.length) {
        assert.equal(xml, '<testsuites/>');
        continue;
      }
      const parsed = junit(xml);
      assert(parsed.cases.length, 'unexpected empty report');
      assert.deepEqual(parsed.files.sort(), files.toSorted(), 'JUnit files differ from assignment');
      cases.push(...parsed.cases);
      skips.push(...parsed.skips);
    } catch (error) {
      throw new Error('worker ' + index + ': ' + error.message, { cause: error });
    }
  }
  assert.equal(result, 'success', 'worker jobs did not all succeed');
  return { cases: cases.sort(), skips: skips.sort() };
}

function readReport(index) {
  const directory = 'shadow-input/shadow-report-' + process.env.RUN_ATTEMPT + '-' + index;
  const prefix = directory + '/worker-' + index;
  assert.equal(readdirSync(directory).filter(path => path.endsWith('.json')).length, 1, 'expected one worker ' + index + ' receipt');
  return { receipt: JSON.parse(readFileSync(prefix + '.json', 'utf8')), xml: readFileSync(prefix + '.xml', 'utf8') };
}

if (import.meta.main) {
  if (process.argv[2] === 'compare') {
    const { identity, mode, selected, cases, skips } = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    assert.equal(identity.head, process.argv[5]);
    assert.equal(mode, 'full');
    const build = JSON.parse(readFileSync(process.argv[6], 'utf8'));
    for (const key of ['repositoryId', 'head', 'base', 'merge', 'os']) assert.equal(identity[key], build.identity[key], key);
    const emitted = build.files.map(file => file.path).filter(path => path.startsWith('dist/tests/runtime/') && path.endsWith('.test.js'));
    assert.deepEqual(selected, emitted.sort(), 'reference file inventory');
    const reference = junit(readFileSync(process.argv[4], 'utf8'));
    assert.deepEqual(cases, reference.cases.sort());
    assert.deepEqual(skips, reference.skips.sort());
    console.log('Matched', selected.length, 'assigned files,', cases.length, 'cases and', skips.length, 'skips');
  } else {
    assert.equal(process.env.BUILD_RESULT, 'success');
    const plan = await verifiedPlan();
    const reports = workerMatrix(plan, process.env.SHADOW_WORKERS ?? '').map(readReport);
    assert.equal(readdirSync('shadow-input').length, reports.length);
    const results = verifyReports(plan, reports, process.env.WORKERS_RESULT);
    writeFileSync('shadow-summary.json', JSON.stringify({ ...plan, ...results }));
    console.log(plan.mode, plan.reason, results.cases.length, 'cases', results.skips.length, 'skips');
  }
}

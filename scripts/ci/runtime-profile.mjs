/** Offline comparison of previously verified successful full Node JUnit reports.
 * Case durations overlap. These numbers describe aggregate work, not elapsed time.
 */
import { readFileSync } from 'node:fs';

function totals(xml) {
  const results = new Map();
  const content = xml.replace(/<!--[\s\S]*?-->/g, '');
  if (!content.includes('<testsuites>') || !content.trimEnd().endsWith('</testsuites>') || /<(failure|error)\b/.test(content)) throw new Error('Expected a successful Node JUnit report');
  for (const [tag] of content.matchAll(/<testcase\b(?:[^">]|"[^"]*")*>/g)) {
    const file = tag.match(/ file="[^"]*\/dist\/tests\/runtime\/(integration\/[^"]+\.test\.js)"/)?.[1];
    if (!file) continue;
    const seconds = Number(tag.match(/ time="(\d+(?:\.\d+)?)"/)?.[1]);
    if (!Number.isFinite(seconds)) throw new Error('Invalid case time for ' + file);
    results.set(file, (results.get(file) ?? 0) + seconds);
  }
  if (!results.size) throw new Error('Missing integration cases');
  return results;
}

/** Return up to ten files, reporting absent runs by one-based input index. */
export function rankIntegration(reports) {
  if (reports.length < 3) throw new Error('Supply at least three reports');
  const runs = reports.map(totals);
  const files = new Set(runs.flatMap(run => [...run.keys()]));
  return [...files]
    .map(file => {
      const samples = runs.flatMap(run => run.get(file) ?? []).sort((a, b) => a - b);
      const mid = Math.floor(samples.length / 2);
      const seconds = samples.length % 2 ? samples[mid] : (samples[mid - 1] + samples[mid]) / 2;
      const missing = runs.flatMap((run, i) => (run.has(file) ? [] : [i + 1]));
      return { file, seconds, missing };
    })
    .sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file))
    .slice(0, 10);
}

if (import.meta.main) {
  const reports = process.argv.slice(2).map(path => readFileSync(path, 'utf8'));
  console.log(JSON.stringify(rankIntegration(reports), null, 2));
}

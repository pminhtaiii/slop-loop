// Shadow classifier only. Required runtime-tests always uses the complete inventory.
import { spawnSync } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { readFileSync } from 'node:fs';

const document = 'docs/studio-docker-performance.md';
const bootstrap = 'dist/tests/runtime/bootstrap.test.js';
const sha = /^[a-f0-9]{40}$/;

/**
 * Pass the complete runtimeTestFiles output after verifying the build identity.
 * CI checks out the event head and supplies immutable event SHAs. Missing proof
 * selects full except for an unverifiable candidate, which aborts execution.
 */
export function runtimeRoute(files, { env = process.env, cwd = process.cwd() } = {}) {
  if (!files.length) throw Error('Empty runtime inventory');
  const full = reason => ({ mode: 'full', selected: [...files], omitted: [], reason });
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_EVENT_NAME !== 'pull_request') return full('Outside a GitHub pull request');
  const { HEAD_SHA: head, BASE_SHA: base } = env;
  function git(...args) {
    const result = spawnSync('git', ['--no-replace-objects', ...args], { cwd, windowsHide: true });
    return result.status === 0 ? result.stdout : undefined;
  }
  if (!sha.test(head) || git('rev-parse', 'HEAD')?.toString().trim() !== head) throw Error('Cannot verify runtime candidate HEAD_SHA');
  if (env.RUNTIME_SHADOW_SELECTION !== 'true') return full('Shadow selection disabled');
  if (!sha.test(base) || git('rev-parse', '--is-shallow-repository')?.toString().trim() !== 'false') return full('Incomplete base or history');
  const ancestor = git('merge-base', '--all', base, head)?.toString().trim();
  if (!sha.test(ancestor)) return full('No unique merge base');
  const policy = git('show', base + ':scripts/ci/runtime-route.mjs');
  if (!policy?.equals(readFileSync(new URL(import.meta.url)))) return full('Unverified base selection policy');
  // Exactly one raw record. Latin-1 preserves byte identity, including NUL and invalid UTF-8.
  const diff = git('diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', ancestor, head, '--')?.toString('latin1');
  const fields = diff?.split('\0');
  if (fields?.length !== 3 || fields[2] !== '' || fields[1] !== document || !/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(fields[0]))
    return full('Diff is not a single reviewed prose modification');
  const content = git('cat-file', 'blob', head + ':' + document);
  if (!content || !isUtf8(content) || content.includes(0)) return full('Unverified document bytes');
  const selected = files.filter(file => file === bootstrap);
  if (selected.length !== 1) throw Error('Expected exactly one emitted bootstrap test for smoke');
  return { mode: 'smoke', selected, omitted: files.filter(file => file !== bootstrap), reason: 'Reviewed prose only: ' + document };
}

// Before installation the base job assesses eligibility only. Consumers verify the actual inventory.
if (import.meta.main) console.log(runtimeRoute([bootstrap]).mode);

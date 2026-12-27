import { workflowCommands } from './project-workflow-checks.ts';
import { containsCredential, eligiblePath, readGit, readRegular } from './project-source.ts';

export type RecipeId = 'pytest' | 'unittest';
interface Evidence {
  readonly path: string;
  readonly text: string;
}
interface Discovery {
  readonly status: 'preferred' | 'conflict' | 'missing';
  readonly candidates: readonly { readonly id: RecipeId; readonly status: 'unvalidated'; readonly sources: readonly string[] }[];
}
function rank(path: string) {
  if (/^\.github\/workflows\/[\w.-]+\.ya?ml$/u.test(path)) return 0;
  if (/^(?:requirements(?:-dev)?\.txt|pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini)$/u.test(path)) return 1;
  if (/^(?:(?:README|CONTRIBUTING)|docs\/[\w.-]+)\.(?:md|rst)$/iu.test(path)) return 2;
  return;
}
function recipe(line: string): RecipeId | undefined {
  if (/^(?:python3? -m )?pytest(?: -q)?$/u.test(line)) return 'pytest';
  if (/^python3? -m unittest discover$/u.test(line)) return 'unittest';
  return;
}

function explicitChecks(files: readonly Evidence[], catalog: readonly RecipeId[]): Discovery | undefined {
  const matches = new Map<RecipeId, { rank: number; sources: Set<string> }>();
  for (const { path, text } of files) {
    const priority = rank(path);
    if (priority === undefined || !eligiblePath(path)) continue;
    if (containsCredential(text)) continue;
    for (const raw of priority === 0 ? workflowCommands(text) : text.split('\n')) {
      const line = raw.trim();
      let id: RecipeId | undefined;
      if (priority === 0) id = recipe(line);
      else if (priority === 2) id = recipe(/^`([^`]+)`$/u.exec(line)?.[1] ?? line);
      else if ((path.startsWith('requirements') && /^pytest(?:==\d+(?:\.\d+)*)?$/u.test(line)) || (path === 'pytest.ini' && line === '[pytest]')) id = 'pytest';
      else if ((path === 'pyproject.toml' && line === '[tool.pytest.ini_options]') || (path === 'setup.cfg' && line === '[tool:pytest]') || (path === 'tox.ini' && line === '[pytest]')) id = 'pytest';
      if (!id) continue;
      const match = matches.get(id) ?? { rank: priority, sources: new Set<string>() };
      match.rank = Math.min(priority, match.rank);
      match.sources.add(path);
      matches.set(id, match);
    }
  }
  // An explicit but unsupported recipe still rules out guessing another one.
  if (!matches.size) return;
  const ordered = [...matches].filter(([id]) => catalog.includes(id)).sort((a, b) => a[1].rank - b[1].rank);
  return {
    status: !ordered.length ? 'missing' : ordered[0]?.[1].rank === ordered[1]?.[1].rank ? 'conflict' : 'preferred',
    candidates: ordered.map(([id, match]) => ({ id, status: 'unvalidated', sources: [...match.sources].sort((a, b) => (rank(a) ?? 0) - (rank(b) ?? 0) || a.localeCompare(b)) })),
  };
}

const pytestFile = /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/u;

function inferredChecks(files: readonly Evidence[], catalog: readonly RecipeId[]): Discovery {
  const sources = new Set<string>();
  if (catalog.includes('pytest')) {
    for (const { path, text } of files) {
      if (pytestFile.test(path) && eligiblePath(path) && !containsCredential(path) && !containsCredential(text)) sources.add(path);
    }
  }
  if (!sources.size) return { status: 'missing', candidates: [] };
  return { status: 'preferred', candidates: [{ id: 'pytest', status: 'unvalidated', sources: [...sources].sort() }] };
}

/** Inspect only eligible saved Python project inputs. No repository strings become command arguments. */
export function discoverChecks(files: readonly Evidence[], catalog: readonly RecipeId[]): Discovery {
  return explicitChecks(files, catalog) ?? inferredChecks(files, catalog);
}

export async function projectChecks(root: string, catalog: readonly RecipeId[]): Promise<Discovery> {
  const names = (await readGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).toString().split('\0');
  if (names.length > 10001) throw Error('LIMIT');
  let remaining = 8 * 1024 * 1024;
  async function readEvidence(paths: readonly string[]) {
    const files = [];
    for (const path of paths) {
      if (!eligiblePath(path)) continue;
      const bytes = await readRegular(root, path);
      if (!bytes || bytes.includes(0)) continue;
      if ((remaining -= bytes.length) < 0) throw Error('LIMIT');
      files.push({ path, text: new TextDecoder('utf8', { fatal: true }).decode(bytes) });
    }
    return files;
  }
  const explicit = explicitChecks(await readEvidence(names.filter(path => rank(path) !== undefined)), catalog);
  if (explicit || !catalog.includes('pytest')) return explicit ?? { status: 'missing', candidates: [] };
  return inferredChecks(await readEvidence(names.filter(path => pytestFile.test(path))), catalog);
}

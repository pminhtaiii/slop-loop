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

// Recognize only direct run fields of block-style jobs.<job>.steps entries.
// Treat scalar contents (including multiline descriptions) as opaque.
function* workflowCommands(text: string) {
  const parents: { indent: number; key: string }[] = [];
  let scalar = Infinity;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent > scalar) continue;
    scalar = Infinity;
    const item = line.startsWith('- ');
    while ((parents.at(-1)?.indent ?? -1) >= indent) {
      const parent = parents.at(-1);
      if (item && parent?.key === 'steps' && parent.indent === indent) break;
      parents.pop();
    }
    if (item) parents.push({ indent, key: '-' });
    const field = item ? line.slice(2).trimStart() : line;
    const column = indent + line.length - field.length;
    if (/^[\w.-]+:\s*(?:#.*)?$/u.test(field)) {
      parents.push({ indent: column, key: field.slice(0, field.indexOf(':')) });
      continue;
    }
    scalar = column;
    if (parents.length === 4 && parents[0]?.key === 'jobs' && parents[0].indent === 0 && parents[2]?.key === 'steps' && parents[3]?.key === '-' && column === parents[3].indent + 2) yield field;
  }
}

/** Inspect only eligible saved Python project inputs. No repository strings become command arguments. */
export function discoverChecks(files: readonly Evidence[], catalog: readonly RecipeId[]): Discovery {
  const matches = new Map<RecipeId, { rank: number; sources: Set<string> }>();
  for (const { path, text } of files) {
    const priority = rank(path);
    if (priority === undefined || !eligiblePath(path)) continue;
    if (containsCredential(text)) continue;
    for (const raw of priority === 0 ? workflowCommands(text) : text.split('\n')) {
      const line = raw.trim();
      let id: RecipeId | undefined;
      if (priority === 0) id = recipe(/^run: +(.+)$/u.exec(line)?.[1] ?? '');
      else if (priority === 2) id = recipe(/^`([^`]+)`$/u.exec(line)?.[1] ?? line);
      else if ((path.startsWith('requirements') && /^pytest(?:==\d+(?:\.\d+)*)?$/u.test(line)) || (path === 'pytest.ini' && line === '[pytest]')) id = 'pytest';
      else if ((path === 'pyproject.toml' && line === '[tool.pytest.ini_options]') || (path === 'setup.cfg' && line === '[tool:pytest]') || (path === 'tox.ini' && line === '[pytest]')) id = 'pytest';
      if (!id || !catalog.includes(id)) continue;
      const match = matches.get(id) ?? { rank: priority, sources: new Set<string>() };
      match.rank = Math.min(priority, match.rank);
      match.sources.add(path);
      matches.set(id, match);
    }
  }
  const ordered = [...matches].sort((a, b) => a[1].rank - b[1].rank);
  return {
    status: !ordered.length ? 'missing' : ordered[0]?.[1].rank === ordered[1]?.[1].rank ? 'conflict' : 'preferred',
    candidates: ordered.map(([id, match]) => ({ id, status: 'unvalidated', sources: [...match.sources].sort((a, b) => (rank(a) ?? 0) - (rank(b) ?? 0) || a.localeCompare(b)) })),
  };
}

export async function projectChecks(root: string, catalog: readonly RecipeId[]): Promise<Discovery> {
  const names = (await readGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).toString().split('\0');
  if (names.length > 10001) throw Error('LIMIT');
  const files = [];
  let remaining = 8 * 1024 * 1024;
  for (const path of names) {
    if (rank(path) === undefined || !eligiblePath(path)) continue;
    const bytes = await readRegular(root, path);
    if (!bytes || bytes.includes(0)) continue;
    if ((remaining -= bytes.length) < 0) throw Error('LIMIT');
    files.push({ path, text: new TextDecoder('utf8', { fatal: true }).decode(bytes) });
  }
  return discoverChecks(files, catalog);
}

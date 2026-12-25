/** Passive Python test hints. Only recipe identities cross the host boundary. */
import { admittedPath, readGit, readSource } from './studio-local-files.ts';

export type CheckRecipe = 'pytest' | 'unittest';
interface Candidate {
  readonly recipe: CheckRecipe;
  readonly sources: readonly string[];
  readonly status: 'unvalidated';
}
export interface Discovery {
  readonly status: 'missing' | 'candidate' | 'conflict';
  readonly candidates: readonly Candidate[];
}
function priority(path: string): number | undefined {
  if (/^\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml$/u.test(path)) return 0;
  if (/^(?:pytest\.ini|pyproject\.toml|setup\.cfg|tox\.ini|requirements(?:-dev)?\.txt)$/u.test(path)) return 1;
  if (/^(?:README(?:\.md|\.rst)?|CONTRIBUTING\.md|docs\/testing\.md)$/iu.test(path)) return 2;
  return;
}
function recipeFor(path: string, rank: number, line: string): CheckRecipe | undefined {
  if (rank === 1) {
    if (path.startsWith('requirements')) return /^pytest(?:==[0-9.]+)?$/iu.test(line) ? 'pytest' : undefined;
    const header = path === 'pyproject.toml' ? '[tool.pytest.ini_options]' : path === 'setup.cfg' ? '[tool:pytest]' : '[pytest]';
    return line === header ? 'pytest' : undefined;
  }
  const hint = rank === 0 ? /^(?:-\s+)?run:\s+(.+)$/u.exec(line)?.[1] : line;
  if (hint === 'pytest' || hint === 'python -m pytest') return 'pytest';
  if (hint === 'python -m unittest discover') return 'unittest';
  return;
}

/** Ranking for both on-demand inspection and the immutable input at repair start. No execution authority. */
export function discoverChecks(files: Readonly<Record<string, string>>, catalog: readonly CheckRecipe[] = ['pytest', 'unittest']): Discovery {
  const matches = new Map<CheckRecipe, { rank: number; sources: string[] }>();
  for (const rank of [0, 1, 2]) {
    for (const path of Object.keys(files).sort()) {
      if (priority(path) !== rank || !admittedPath(path)) continue;
      const content = files[path];
      if (!content) continue;
      for (const raw of content.split('\n')) {
        const recipe = recipeFor(path, rank, raw.trim());
        if (!recipe || !catalog.includes(recipe)) continue;
        const match = matches.get(recipe) ?? { rank, sources: [] };
        if (!match.sources.includes(path)) match.sources.push(path);
        matches.set(recipe, match);
      }
    }
  }
  const candidates = [...matches].map(([recipe, { sources }]) => ({ recipe, sources, status: 'unvalidated' as const }));
  return { status: !matches.size ? 'missing' : matches.size > 1 && matches.get('pytest')?.rank === matches.get('unittest')?.rank ? 'conflict' : 'candidate', candidates };
}

export async function inspectChecks(root: string, catalog?: readonly CheckRecipe[]): Promise<Discovery> {
  const paths = (await readGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).split('\0').filter(path => priority(path) !== undefined);
  if (paths.length > 64) throw Error('CHECK_LIMIT');
  const files: Record<string, string> = {};
  for (const path of paths) {
    const content = await readSource(root, path).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    });
    if (content !== undefined) files[path] = content;
  }
  return discoverChecks(files, catalog);
}

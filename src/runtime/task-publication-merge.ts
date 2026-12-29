/** Project the repair's line ranges onto the publication base. Never guess a new context. */
import { readGit } from './project-source.ts';
import { ensure } from './task-state.ts';

interface Edit {
  start: number;
  end: number;
  lines: string[];
}
function lines(text: string) {
  return text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
}

async function ranges(root: string, path: string, from: string, to: string, source: string[], target: string[]): Promise<Edit[]> {
  const diff = (await readGit(root, ['--literal-pathspecs', 'diff', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--unified=0', from, to, '--', path])).toString();
  const edits: Edit[] = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gmu)) {
    const count = Number(m[2] ?? 1),
      size = Number(m[4] ?? 1);
    const start = Number(m[1]) - (count ? 1 : 0),
      at = Number(m[3]) - (size ? 1 : 0);
    edits.push({ start, end: start + count, lines: target.slice(at, at + size) });
  }
  ensure(apply(source, edits) === target.join(''));
  return edits;
}
function apply(source: string[], edits: Edit[]) {
  const result: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    ensure(edit.start >= cursor && edit.end <= source.length);
    result.push(source.slice(cursor, edit.start).join(''), edit.lines.join(''));
    cursor = edit.end;
  }
  return result.join('') + source.slice(cursor).join('');
}
function intersects(a: Edit, b: Edit) {
  if (a.start === a.end || b.start === b.end) return a.start <= b.end && b.start <= a.end;
  return a.start < b.end && b.start < a.end;
}

export async function separate(
  root: string,
  path: string,
  capture: string,
  tree: string,
  baseTip: string,
  initial: string,
  after: string,
  base: string,
): Promise<{ text: string; overlaps: string[] } | undefined> {
  const source = lines(initial);
  const repair = await ranges(root, path, capture, tree, source, lines(after));
  const excluded = await ranges(root, path, capture, baseTip, source, lines(base));
  const retained: Edit[] = [];
  const overlaps: string[] = [];
  for (const edit of excluded) {
    const changes = repair.filter(r => intersects(r, edit));
    if (!changes.length) retained.push(edit);
    else {
      const match = changes[0];
      if (changes.length !== 1 || !match || edit.start !== match.start || edit.end !== match.end || edit.start === edit.end || !edit.lines.length) return;
      overlaps.push(
        path +
          ' · ' +
          (edit.start + 1) +
          '\n' +
          edit.lines.map(line => '-' + line).join('') +
          '\n' +
          source
            .slice(edit.start, edit.end)
            .map(line => '+' + line)
            .join(''),
      );
    }
  }
  return {
    text: apply(
      source,
      [...repair, ...retained].sort((a, b) => a.start - b.start),
    ),
    overlaps,
  };
}

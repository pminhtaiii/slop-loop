/** Pure unified-diff section parser, hunk applier, and edit counter for the patch receiver. */
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
const NO_NEWLINE_MARKER = '\\ No newline at end of file';

export interface HunkLine {
  readonly marker: ' ' | '-' | '+';
  readonly text: string;
  readonly noNewline?: boolean;
}

export interface Hunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newCount: number;
  readonly body: readonly HunkLine[];
}

export interface FileHunks {
  readonly oldPath: string | null;
  readonly newPath: string | null;
  readonly hunks: readonly Hunk[];
}

interface MutableHunkLine {
  readonly marker: ' ' | '-' | '+';
  readonly text: string;
  noNewline?: boolean;
}

interface MutableHunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newCount: number;
  readonly body: MutableHunkLine[];
}

function diffPath(raw: string, prefix: string): string | null {
  const token = raw.replace(/\r$/u, '').split('\t')[0] ?? '';
  if (token === '/dev/null') return null;
  return token.startsWith(prefix) ? token.slice(prefix.length) : token;
}

/**
 * Every file section of one unified diff, in order, with each hunk's raw body lines. A hunk body is
 * bounded by its header's line counts, so a following `--- ` file header is never swallowed as a
 * removal line, and a body that does not reach its declared counts is malformed.
 */
export function parseSections(diff: string): FileHunks[] | null {
  const sections: FileHunks[] = [];
  let oldPath: string | null = null;
  let current: { oldPath: string | null; newPath: string | null; hunks: MutableHunk[] } | null = null;
  let open: { readonly hunk: MutableHunk; readonly oldCount: number; readonly newCount: number } | null = null;
  let lastLine: MutableHunkLine | null = null;
  let oldSeen = 0;
  let newSeen = 0;
  const lines = diff.split('\n');
  for (const line of lines) {
    if (line.startsWith('\\')) {
      if (line.replace(/\r$/u, '') !== NO_NEWLINE_MARKER) return null;
      if (!lastLine || lastLine.noNewline) return null;
      lastLine.noNewline = true;
      continue;
    }
    if (open !== null) {
      const marker = line[0];
      const advancesOld = marker === ' ' || marker === '-';
      const advancesNew = marker === ' ' || marker === '+';
      if (advancesOld || advancesNew) {
        if (advancesOld) oldSeen += 1;
        if (advancesNew) newSeen += 1;
        if (oldSeen > open.oldCount || newSeen > open.newCount) return null;
        const hunkLine: MutableHunkLine = { marker, text: line.slice(1), noNewline: false };
        open.hunk.body.push(hunkLine);
        lastLine = hunkLine;
        if (oldSeen === open.oldCount && newSeen === open.newCount) open = null;
        continue;
      }
      return null;
    }
    if (line.startsWith('--- ')) {
      if (current) sections.push(current);
      oldPath = diffPath(line.slice(4), 'a/');
      current = { oldPath, newPath: null, hunks: [] };
      lastLine = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      if (!current) return null;
      // The explicit null destination of a deletion is kept so the deletion refusal sees it first.
      current = { oldPath, newPath: diffPath(line.slice(4), 'b/'), hunks: current.hunks };
      lastLine = null;
      continue;
    }
    const header = HUNK.exec(line);
    if (header) {
      if (!current) return null;
      const oldCount = header[2] === undefined ? 1 : Number(header[2]);
      const newCount = header[4] === undefined ? 1 : Number(header[4]);
      const hunk: MutableHunk = { oldStart: Number(header[1]), oldCount, newCount, body: [] };
      current.hunks.push(hunk);
      oldSeen = 0;
      newSeen = 0;
      open = { hunk, oldCount, newCount };
      lastLine = null;
      continue;
    }
    if (line.length === 0) continue;
    return null;
  }
  if (open !== null) return null;
  if (current) sections.push(current);
  return sections;
}

function linesOf(content: string, newline: '\r\n' | '\n' = '\n'): { readonly lines: readonly string[]; readonly trailingNewline: boolean } {
  if (content === '') return { lines: [], trailingNewline: false };
  const trailingNewline = content.endsWith(newline);
  return { lines: (trailingNewline ? content.slice(0, -newline.length) : content).split(newline), trailingNewline };
}

/**
 * Applies the hunks for one path to its current bytes. Refuses a context or removal line that does
 * not match the file at its declared position, so a foreign or stale patch never lands.
 * When the current file uses CRLF line breaks exclusively, CRLF is preserved in the output.
 */
export function applyHunks(source: string | null, hunks: readonly Hunk[]): string {
  const isCrlf = source !== null && source.includes('\r\n') && !/(?<!\r)\n/.test(source);
  const newline = isCrlf ? '\r\n' : '\n';
  const { lines: sourceLines, trailingNewline } = source === null ? { lines: [], trailingNewline: true } : linesOf(source, newline);
  const output: string[] = [];
  let cursor = 0;
  let lastNewSideNoNewline: boolean | undefined = undefined;
  for (const hunk of hunks) {
    const start = source === null && hunk.oldStart === 0 ? 0 : hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (start < cursor || start > sourceLines.length) throw new Error('PATCH_CONTEXT_MISMATCH: hunk start is outside the current file');
    while (cursor < start) output.push(sourceLines[cursor++] as string);
    for (const line of hunk.body) {
      const text = isCrlf && line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text;
      if (line.marker === ' ' || line.marker === '-') {
        if (sourceLines[cursor] !== text) throw new Error('PATCH_CONTEXT_MISMATCH: hunk line does not match the current file');
        if (line.noNewline) {
          if (cursor !== sourceLines.length - 1 || trailingNewline) {
            throw new Error('PATCH_CONTEXT_MISMATCH: hunk specifies no newline at EOF but file has newline or more lines');
          }
        }
        cursor += 1;
        if (line.marker === ' ') output.push(text);
      } else if (line.marker === '+') {
        output.push(text);
      } else {
        throw new Error('PATCH_CONTEXT_MISMATCH: unknown hunk line marker');
      }
      if (line.marker === '+' || line.marker === ' ') {
        lastNewSideNoNewline = line.noNewline ?? false;
      }
    }
  }
  const hadRemainingSource = cursor < sourceLines.length;
  while (cursor < sourceLines.length) output.push(sourceLines[cursor++] as string);
  const finalNewline = hadRemainingSource ? trailingNewline : lastNewSideNoNewline !== undefined ? !lastNewSideNoNewline : source === null ? true : trailingNewline;
  const text = output.join(newline);
  return output.length === 0 ? '' : finalNewline ? `${text}${newline}` : text;
}

/**
 * Counts the total added and deleted lines across all hunks of a unified diff.
 * Returns null if the diff is unparseable or contains no sections.
 */
export function countPatchEdits(diff: string): number | null {
  const sections = parseSections(diff);
  if (!sections || sections.length === 0) return null;
  let edits = 0;
  for (const section of sections) {
    for (const hunk of section.hunks) {
      for (const line of hunk.body) {
        if (line.marker === '+' || line.marker === '-') {
          edits += 1;
        }
      }
    }
  }
  return edits;
}

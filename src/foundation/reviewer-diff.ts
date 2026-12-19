import { isCanonicalRelativePath, type TrustedDiffLines } from '../contracts/foundation/uc03.ts';

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

function diffPath(raw: string, prefix: string): string | null {
  // Strip only a CRLF carriage return: trim() would also drop path characters isCanonicalRelativePath permits.
  const token = raw.replace(/\r$/u, '').split('\t')[0] ?? '';
  if (token === '/dev/null') return null;
  const path = token.startsWith(prefix) ? token.slice(prefix.length) : token;
  return isCanonicalRelativePath(path) ? path : null;
}

/** Changed lines only: old = removed lines, new = added lines. Null means "not a unified diff". */
export function parseUnifiedDiff(diff: string, strictBody = false): TrustedDiffLines | null {
  const files: Record<string, { oldLines: number[]; newLines: number[] }> = {};
  let oldPath: string | null = null;
  let sawOldHeader = false;
  let current: { oldLines: number[]; newLines: number[] } | null = null;
  let hunk: { target: { oldLines: number[]; newLines: number[] }; oldNo: number; newNo: number; oldLeft: number; newLeft: number } | null = null;
  let sawHunk = false;
  for (const line of diff.split('\n')) {
    if (hunk === null) {
      if (line.startsWith('--- ')) {
        oldPath = diffPath(line.slice(4), 'a/');
        sawOldHeader = true;
      } else if (line.startsWith('+++ ')) {
        if (!sawOldHeader) return null;
        sawOldHeader = false;
        // shortcut: a rename binds findings to the new path only; upgrade if cross-path reviews appear.
        const path = diffPath(line.slice(4), 'b/') ?? oldPath;
        if (path === null) return null;
        current = files[path] ?? { oldLines: [], newLines: [] };
        files[path] = current;
      } else {
        const header = HUNK_HEADER.exec(line);
        if (!header) {
          if (strictBody && sawHunk && line !== '' && line.replace(/\r$/u, '') !== '\\ No newline at end of file' && !/^(?:diff --git |index )/u.test(line)) return null;
          continue;
        }
        if (current === null) return null;
        sawHunk = true;
        hunk = {
          target: current,
          oldNo: Number(header[1]),
          newNo: Number(header[3]),
          oldLeft: header[2] === undefined ? 1 : Number(header[2]),
          newLeft: header[4] === undefined ? 1 : Number(header[4]),
        };
        if (hunk.oldLeft === 0 && hunk.newLeft === 0) hunk = null;
      }
      continue;
    }
    if (line.startsWith('\\')) continue;
    const marker = line[0];
    if (marker === ' ') {
      hunk.oldNo++;
      hunk.newNo++;
      hunk.oldLeft--;
      hunk.newLeft--;
    } else if (marker === '-') {
      hunk.target.oldLines.push(hunk.oldNo++);
      hunk.oldLeft--;
    } else if (marker === '+') {
      hunk.target.newLines.push(hunk.newNo++);
      hunk.newLeft--;
    } else {
      return null;
    }
    if (hunk.oldLeft < 0 || hunk.newLeft < 0) return null;
    if (hunk.oldLeft === 0 && hunk.newLeft === 0) hunk = null;
  }
  if (hunk !== null || !sawHunk || Object.keys(files).length === 0) return null;
  return files;
}

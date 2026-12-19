import type { StudioExcerpts } from './studio-question-excerpts.ts';
import { sanitizeActivityText } from './workspace-ui-activity.ts';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const idOr = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : fb);
const codeOf = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_CODE.test(v) ? v : fb);
const posInt = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : fb);
function scrub(raw: string, tok: string, max = 1000, multi = false): string {
  const s = tok.length >= 6 ? raw.replaceAll(tok, '[redacted]') : raw;
  if (!multi) return sanitizeActivityText(s, max);
  const out = s
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(l => sanitizeActivityText(l, max, false))
    .join('\n');
  return out.length <= max ? out : `${out.slice(0, Math.max(0, max - 1))}…`;
}

function scrubPath(raw: string, tok: string): string {
  if (Buffer.byteLength(raw, 'utf8') > 1024 || /[\\:\u0000-\u001f]/u.test(raw) || raw.split('/').some(part => !part || part === '.' || part === '..')) return '[path]';
  const safe = tok.length >= 6 ? raw.replaceAll(tok, '[redacted]') : raw;
  return safe
    .split('/')
    .map(part => sanitizeActivityText(part, 1024, false))
    .join('/');
}

export function buildSnap(
  sid: string,
  ver: number,
  expired: boolean,
  taskId: string | null,
  turnId: string | null,
  status: string,
  d: Record<string, unknown> | null,
  tok: string,
  excerpts?: StudioExcerpts,
): Record<string, unknown> & { kind: string | null; claims: unknown[]; citations: unknown[]; limitations: string[]; clarification: { clarificationId: string } | null } {
  const arr = (k: string): unknown[] => (d && Array.isArray(d[k]) ? d[k] : []);
  const sc = (v: unknown, m = 1000, nl = false): string | undefined => (typeof v === 'string' ? scrub(v, tok, m, nl) : undefined);
  const kind = d ? codeOf(d['kind'], '') || null : null;
  const citations = arr('citations').flatMap(c => {
    if (!rec(c)) return [];
    const p = str(c['path']) ?? str(c['file']) ?? '';
    if (!p) return [];
    const rng = rec(c['range']) ? c['range'] : c;
    const s = posInt(Number(rng['startLine'] ?? c['startLine'] ?? c['line'] ?? 1), 1);
    const e = Math.max(s, posInt(Number(rng['endLine'] ?? c['endLine'] ?? s), s));
    const rawId = str(c['evidenceId']);
    const ex = sc((rawId ? excerpts?.read(d?.['identity'], sid, taskId, rawId, p, s, e) : undefined) ?? c['excerpt'] ?? c['snippet'], 1200, true);
    const sym = sc(c['symbol'], 160);
    const evId = idOr(c['evidenceId'], '');
    return [{ ...(evId ? { evidenceId: evId } : {}), path: scrubPath(p, tok), startLine: s, endLine: e, ...(sym ? { symbol: sym } : {}), ...(ex ? { excerpt: ex } : {}) }];
  });
  const claims = arr('claims').flatMap((c, i) =>
    rec(c) && typeof c['text'] === 'string'
      ? [
          {
            sources: citations.flatMap((cit, index) =>
              cit.evidenceId &&
              Array.isArray(c['evidence']) &&
              c['evidence'].some(
                (ref: unknown) => rec(ref) && ref['evidenceId'] === cit.evidenceId && rec(ref['range']) && ref['range']['startLine'] === cit.startLine && ref['range']['endLine'] === cit.endLine,
              )
                ? [index]
                : [],
            ),
            claimId: idOr(c['claimId'], `c-${i + 1}`),
            text: scrub(c['text'], tok, 1200),
            kind: c['kind'] === 'inference' ? ('inference' as const) : ('observation' as const),
          },
        ]
      : [],
  );
  const limitations = arr('limitations').flatMap(v => (typeof v === 'string' ? [scrub(v, tok, 500)] : []));
  const rc = d && rec(d['clarification']) && typeof d['clarification']['question'] === 'string' ? d['clarification'] : null;
  const clarExp = rc ? sc(rc['explanation'], 600) : undefined;
  const clarification = rc
    ? {
        clarificationId: idOr(rc['clarificationId'], 'clarification-1'),
        round: posInt(rc['round'], 1),
        question: scrub(String(rc['question']), tok, 600),
        ...(clarExp ? { explanation: clarExp } : {}),
      }
    : null;
  const answer = claims.length ? claims.map(c => c.text).join('\n\n') : (d && (sc(d['answer'], 2000) || sc(d['explanation'], 800) || sc(d['message'], 400))) || clarification?.question || '';
  return { sessionId: sid, sessionVersion: ver, expired, taskId, turnId, status, kind, answer, claims, citations, limitations, clarification };
}

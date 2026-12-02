/** Secret-scrubbed lexical tokenizer for Contentless SQLite FTS5 indexing and BM25 queries. */
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';

const PEM_BLOCK_RE = /-----BEGIN[ A-Z0-9_-]+-----[\s\S]*?(?:-----END[ A-Z0-9_-]+-----|$)/gu;
const URL_CREDENTIAL_RE = /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/giu;
const AUTH_SCHEME_RE =
  /\b(?:(?:[Bb]earer|BEARER)\s+(?:[A-Za-z0-9\-._~+/]{6,}=+|(?=[A-Za-z0-9\-._~+/]*(?:[0-9]|[a-z][A-Z]))[A-Za-z0-9\-._~+/]{8,}=*)|(?:[Bb]asic|BASIC)\s+(?:[A-Za-z0-9+/]{6,}={1,2}|(?=[A-Za-z0-9+/]*(?:[0-9]|[a-z][A-Z]))[A-Za-z0-9+/]{12,}|([A-Za-z0-9+/]{20,})))(?=$|[\s,;()[\]{}'"])/gu;
const MODULAR_CRYPT_RE =
  /\$(?:argon2(?:id|i|d)(?:\$v=\d+)?\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+|2[abxy]\$\d{2}\$[./A-Za-z0-9]{53}|1\$[^$:\\\r\n]{0,8}\$[./A-Za-z0-9]{22}|(?:5|6|sm3)\$(?:rounds=\d+\$)?[^$:\\\r\n]{1,16}\$[./A-Za-z0-9]{43,86}|sha1\$\d+\$[./A-Za-z0-9]{1,64}\$[./A-Za-z0-9]{28}|md5(?:,rounds=\d+)?\$[./A-Za-z0-9]{8}\${1,2}[./A-Za-z0-9]{22}|(?:y|gy|sm3y)\$[./A-Za-z0-9]+\$[./A-Za-z0-9]{0,86}\$[./A-Za-z0-9]{43}|7\$[./A-Za-z0-9]{11,97}\$[./A-Za-z0-9]{43})(?![/A-Za-z0-9])/gu;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu;
const PREFIXED_SECRET_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat)_[A-Za-z0-9_]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|MARKER_SECRET[A-Za-z0-9_-]*)\b/gu;
const SENSITIVE_ASSIGNMENT_RE =
  /\b([A-Za-z_][A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|api_?key|access_?key|private_?key|client_?secret|access_?token|auth_?token|refresh_?token|session_?token|bearer_?token|credential|creds?|connection_?string|dsn)|password|passwd|secret|api_?key|access_?key|private_?key|client_?secret|token)\b\s*(?::|=)\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|(?![A-Za-z_][A-Za-z0-9_.]*\s*(?:\(|\[))[^\s,;()[\]{}'"]+)/giu;
const WORD_RUN_RE = /[\p{L}\p{N}_-]+/gu;
const LONG_HEX_RE = /^[0-9a-f]{24,}$/iu;
const LONG_DIGITS_RE = /^\d{6,}$/u;
const MAX_CHUNK_TOKENS = 256;
const MAX_CHUNK_TOKEN_BYTES = 4096;
const MAX_QUERY_TOKENS = 24;

const STOP_WORDS = new Set(['def', 'return', 'none', 'true', 'false', 'self', 'cls', 'import', 'from', 'pass', 'class', 'the', 'and', 'for', 'with', 'this', 'that', 'into', 'are', 'was']);

function shannonEntropy(raw: string): number {
  const counts = new Map<string, number>();
  for (const ch of raw) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / raw.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isOpaqueSecretToken(raw: string): boolean {
  if (raw.length > 64 || LONG_HEX_RE.test(raw) || LONG_DIGITS_RE.test(raw)) return true;
  if (raw.length < 20) return false;
  let classes = 0;
  if (/[a-z]/u.test(raw)) classes++;
  if (/[A-Z]/u.test(raw)) classes++;
  if (/[0-9]/u.test(raw)) classes++;
  if (/[_-]/u.test(raw)) classes++;
  return classes >= 3 && shannonEntropy(raw) >= 3.6;
}

/** Replaces credential-like literals and auth headers with non-sensitive placeholders before indexing or querying. */
export function scrubSensitiveValues(text: string): string {
  return text
    .replace(PEM_BLOCK_RE, ' ')
    .replace(MODULAR_CRYPT_RE, ' ')
    .replace(URL_CREDENTIAL_RE, '$1')
    .replace(AUTH_SCHEME_RE, (match: string, unpaddedBasic: string | undefined) => {
      if (!unpaddedBasic) return ' ';
      // Some valid Basic values are entirely letters and have no padding.
      const decoded = Buffer.from(unpaddedBasic, 'base64');
      return decoded.toString('base64') === unpaddedBasic && /^[^:\p{C}\uFFFD]+:[^\p{C}\uFFFD]*$/u.test(decoded.toString('utf8')) ? ' ' : match;
    })
    .replace(JWT_RE, ' ')
    .replace(PREFIXED_SECRET_RE, ' ')
    .replace(SENSITIVE_ASSIGNMENT_RE, ' $1 ');
}

function expandIdentifierParts(raw: string): readonly string[] {
  if (isOpaqueSecretToken(raw)) return [];
  const spaced = raw
    .replace(/[_-]+/gu, ' ')
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, '$1 $2');
  const results: string[] = [];
  for (const part of spaced.split(/\s+/u)) {
    const clean = part.toLowerCase();
    if (clean.length < 2 || clean.length > 64) continue;
    if (LONG_DIGITS_RE.test(clean) || LONG_HEX_RE.test(clean) || STOP_WORDS.has(clean)) continue;
    results.push(clean);
  }
  return results;
}

function collectTokens(text: string, maxTokens: number, maxBytes: number): readonly string[] {
  const seen = new Set<string>();
  const collected: string[] = [];
  let byteCount = 0;
  const scrubbed = scrubSensitiveValues(text);
  for (const match of scrubbed.matchAll(WORD_RUN_RE)) {
    for (const token of expandIdentifierParts(match[0])) {
      if (seen.has(token)) continue;
      const needed = Buffer.byteLength(token, 'utf8') + (collected.length > 0 ? 1 : 0);
      if (collected.length >= maxTokens || byteCount + needed > maxBytes) return collected;
      seen.add(token);
      collected.push(token);
      byteCount += needed;
    }
  }
  return collected;
}

/** Extracts secret-scrubbed, lowercase lexical tokens for Contentless FTS5 indexing; returns empty string if protected content is detected. */
export function extractSafeLexicalTokens(text: string, extras: readonly (string | null | undefined)[] = []): string {
  if (!text || containsProtectedContent(text)) return '';
  for (const extra of extras) {
    if (extra && containsProtectedContent(extra)) return '';
  }
  const combined = [...extras.filter((item): item is string => typeof item === 'string' && item.length > 0), text].join(' ');
  return collectTokens(combined, MAX_CHUNK_TOKENS, MAX_CHUNK_TOKEN_BYTES).join(' ');
}

/** Extracts bounded, safe query tokens for SQLite FTS5 BM25 matching. */
export function extractLexicalQueryTokens(query: string): readonly string[] {
  if (!query || containsProtectedContent(query)) return [];
  return collectTokens(query, MAX_QUERY_TOKENS, 1024);
}

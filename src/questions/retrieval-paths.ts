/** Matches explicit file paths and basenames mentioned in user questions against indexed repository files. */

const TOKEN_RE = /[^\s"'`<>()[\]{},;!?]+/gu;

function cleanCandidateToken(raw: string): string {
  return raw
    .replace(/\\/gu, '/')
    .replace(/^(?:\.\/)+/u, '')
    .replace(/^['"]+|['".:]+$/gu, '');
}

/** Recognizes indexed repository paths referenced by relative path or exact basename with extension. */
export function recognizeQuestionPaths(query: string, indexedPaths: readonly string[]): ReadonlySet<string> {
  if (!query || indexedPaths.length === 0) return new Set();
  const exactSet = new Set(indexedPaths);
  const lowerPathMap = new Map<string, string[]>();
  const basenameMap = new Map<string, string[]>();

  for (const path of indexedPaths) {
    const lower = path.toLowerCase();
    const byLower = lowerPathMap.get(lower) ?? [];
    byLower.push(path);
    lowerPathMap.set(lower, byLower);

    const base = path.split('/').pop() ?? path;
    const dotIndex = base.lastIndexOf('.');
    if (dotIndex > 0 && dotIndex < base.length - 1) {
      const lowerBase = base.toLowerCase();
      const byBase = basenameMap.get(lowerBase) ?? [];
      byBase.push(path);
      basenameMap.set(lowerBase, byBase);
    }
  }

  const matched = new Set<string>();
  for (const rawMatch of query.matchAll(TOKEN_RE)) {
    const candidate = cleanCandidateToken(rawMatch[0]);
    if (!candidate) continue;
    if (candidate.includes('/')) {
      if (exactSet.has(candidate)) {
        matched.add(candidate);
      } else {
        const lowerHits = lowerPathMap.get(candidate.toLowerCase());
        if (lowerHits && lowerHits.length === 1 && lowerHits[0]) matched.add(lowerHits[0]);
      }
      continue;
    }
    if (exactSet.has(candidate)) {
      matched.add(candidate);
      continue;
    }
    const lowerExact = lowerPathMap.get(candidate.toLowerCase());
    if (lowerExact && lowerExact.length === 1 && lowerExact[0]) {
      matched.add(lowerExact[0]);
    }
    const dotIndex = candidate.lastIndexOf('.');
    if (dotIndex > 0 && dotIndex < candidate.length - 1) {
      const baseHits = basenameMap.get(candidate.toLowerCase());
      if (baseHits) {
        for (const hit of baseHits) matched.add(hit);
      }
    }
  }

  return matched;
}

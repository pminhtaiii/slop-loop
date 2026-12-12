/** Off-repo, off-target held-out case loader implementing QuestionHeldOutInputPortV1. */
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationCaseV1, QuestionHeldOutBindingV1, QuestionHeldOutInputPortV1 } from './types.ts';
import { validateQuestionEvaluationCase } from './validation.ts';

export interface FileHeldOutInputPortOptions {
  readonly path: string;
  readonly repoRoot: string;
  readonly targetRoots: readonly string[];
  readonly minCases?: number;
  readonly minPerBand?: number;
}

function within(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

async function resolveContainmentBoundary(candidatePath: string): Promise<string> {
  const abs = resolve(candidatePath);
  return existsSync(abs) ? await realpath(abs) : abs;
}

export function createHeldOutBinding(loaded: { readonly inventoryDigest: string; readonly cases: readonly QuestionEvaluationCaseV1[] }): QuestionHeldOutBindingV1 {
  return freezeQuestionEvaluation({
    storageBoundary: 'off-repo-off-target',
    sourceDigest: loaded.inventoryDigest,
    caseCount: loaded.cases.length,
  });
}

/** Loads held-out evaluation cases only from an off-repo, off-target path with >= 9 cases (>= 3 per size band). */
export function createFileHeldOutInputPort(options: FileHeldOutInputPortOptions): QuestionHeldOutInputPortV1 {
  const minCases = options?.minCases ?? 9;
  const minPerBand = options?.minPerBand ?? 3;
  return Object.freeze({
    async load() {
      if (
        !options ||
        typeof options.path !== 'string' ||
        !options.path.trim() ||
        typeof options.repoRoot !== 'string' ||
        !options.repoRoot.trim() ||
        !Array.isArray(options.targetRoots) ||
        !Number.isSafeInteger(minCases) ||
        minCases < 9 ||
        !Number.isSafeInteger(minPerBand) ||
        minPerBand < 3
      ) {
        return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
      }
      const absCandidate = resolve(options.path);
      const repoBoundary = await resolveContainmentBoundary(options.repoRoot);
      const targetBoundaries = await Promise.all(options.targetRoots.map(root => resolveContainmentBoundary(root)));
      const boundaries = [repoBoundary, ...targetBoundaries];
      if (boundaries.some(boundary => within(boundary, absCandidate))) {
        return { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' } as const;
      }
      let linkStat: Awaited<ReturnType<typeof lstat>>;
      let resolvedPath: string;
      try {
        linkStat = await lstat(absCandidate);
        resolvedPath = await realpath(absCandidate);
      } catch {
        return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
      }
      if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
        return { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' } as const;
      }
      if (boundaries.some(boundary => within(boundary, resolvedPath))) {
        return { status: 'unavailable', reasonCode: 'held-out-isolation-unavailable' } as const;
      }
      let parsed: unknown;
      try {
        const rawText = await readFile(resolvedPath, 'utf8');
        parsed = JSON.parse(rawText);
      } catch {
        return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
      }
      const rawCases = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Array.isArray((parsed as Record<string, unknown>)['cases'])
          ? ((parsed as Record<string, unknown>)['cases'] as unknown[])
          : null;
      if (!rawCases || rawCases.length < minCases) {
        return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
      }
      const validated: QuestionEvaluationCaseV1[] = [];
      const seenIds = new Set<string>();
      const bandCounts: Record<'small' | 'medium' | 'large', number> = { small: 0, medium: 0, large: 0 };
      for (const rawCase of rawCases) {
        const checked = validateQuestionEvaluationCase(rawCase);
        if (!checked.ok || checked.value.publicCase.split !== 'held-out' || seenIds.has(checked.value.publicCase.caseId)) {
          return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
        }
        seenIds.add(checked.value.publicCase.caseId);
        bandCounts[checked.value.publicCase.sizeBand] += 1;
        validated.push(checked.value);
      }
      if (bandCounts.small < minPerBand || bandCounts.medium < minPerBand || bandCounts.large < minPerBand) {
        return { status: 'unavailable', reasonCode: 'held-out-material-unavailable' } as const;
      }
      const cases = freezeQuestionEvaluation(validated);
      const inventoryDigest = questionEvaluationDigest(cases);
      const isolationDigest = questionEvaluationDigest({ storageBoundary: 'off-repo-off-target', sourceDigest: inventoryDigest, caseCount: cases.length });
      return Object.freeze({ status: 'available' as const, inventoryDigest, isolationDigest, cases });
    },
  });
}

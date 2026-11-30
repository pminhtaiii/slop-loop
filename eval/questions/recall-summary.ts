/** Aggregation helpers for UC-02 retrieval Recall@5 family, scenario, and language coverage. */
import { QUESTION_RETRIEVAL_LANGUAGES, QUESTION_RETRIEVAL_SCENARIO_FAMILIES } from './types.ts';
import type { QuestionRetrievalBenchmarkCaseV1 } from './types.ts';
import type { QuestionRetrievalTurnScore, RetrievalFamilyGateSummary, RetrievalLanguageCoverage, RetrievalScenarioCoverage } from './recall-types.ts';

function positiveMacroRecall(positive: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): number | null {
  const scores = positive.map(item => byCaseId.get(item.caseId));
  const allScored = positive.length > 0 && scores.every(score => score && score.recallAt5 !== null && score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid');
  return allScored ? scores.reduce((sum, score) => sum + (score?.recallAt5 ?? 0), 0) / positive.length : null;
}

export function summarizeFamilies(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalFamilyGateSummary[] {
  return QUESTION_RETRIEVAL_SCENARIO_FAMILIES.map(family => {
    const requiredCases = cases.filter(item => item.family === family && item.required);
    const failingCaseIds = requiredCases.filter(item => !byCaseId.get(item.caseId)?.accepted).map(item => item.caseId);
    return {
      family,
      requiredCount: requiredCases.length,
      passedCount: requiredCases.length - failingCaseIds.length,
      passed: requiredCases.length > 0 && failingCaseIds.length === 0,
      failingCaseIds,
    };
  });
}

export function summarizeScenarios(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalScenarioCoverage[] {
  return QUESTION_RETRIEVAL_SCENARIO_FAMILIES.map(family => {
    const subset = cases.filter(item => item.family === family);
    const positive = subset.filter(item => item.family !== 'absent-functionality');
    return {
      family,
      totalCases: subset.length,
      positiveCases: positive.length,
      requiredCases: subset.filter(item => item.required).length,
      macroRecallAt5: positiveMacroRecall(positive, byCaseId),
    };
  });
}

export function summarizeLanguages(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalLanguageCoverage[] {
  return QUESTION_RETRIEVAL_LANGUAGES.map(language => {
    const subset = cases.filter(item => item.language === language);
    const positive = subset.filter(item => item.family !== 'absent-functionality');
    return {
      language,
      totalCases: subset.length,
      positiveCases: positive.length,
      absenceCases: subset.length - positive.length,
      macroRecallAt5: positiveMacroRecall(positive, byCaseId),
    };
  }).filter(item => item.totalCases > 0);
}

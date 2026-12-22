/** Subcommand handlers (`check`, `regrade`, `merge-ragas`) extracted from question-eval.ts. */
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createFileHeldOutInputPort } from '../../eval/questions/held-out-loader.ts';
import { mergeRagasIntoLiveCampaign, regradeLiveQuestionCampaign, type LiveCampaignOutcome } from '../../eval/questions/live-campaign.ts';
import type { QuestionEvaluationCaseV1 } from '../../eval/questions/types.ts';
import { assertSafeOutDir, formatSafeError, safeRealpath, stringFlag } from './question-cli-shared.ts';

export interface QuestionEvalCommandResult {
  readonly exitCode: number;
  readonly command: 'check' | 'run' | 'regrade' | 'merge-ragas' | 'help';
  readonly ok: boolean;
  readonly reasonCode?: string;
  readonly outcome?: LiveCampaignOutcome;
}

export async function runCheckSubcommand(input: {
  readonly cwd: string;
  readonly flags: Readonly<Record<string, string | boolean>>;
  readonly outDir: string;
  readonly targetWorkspace: string | undefined;
  readonly heldOutArg: string | undefined;
  readonly modelId: string;
  readonly apiKey: string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}): Promise<QuestionEvalCommandResult> {
  const repoRoot = await safeRealpath(input.cwd);
  const targetRoots = input.targetWorkspace ? [await safeRealpath(input.targetWorkspace)] : [];
  if (!/^[\x21-\x7e]{8,512}$/u.test(input.apiKey)) {
    input.err('check failed: missing or invalid GEMINI_API_KEY / GOOGLE_API_KEY');
    return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-api-key' };
  }
  if (!assertSafeOutDir(input.outDir, repoRoot, targetRoots)) {
    input.err('check failed: --out directory must be outside repository and target workspace roots');
    return { exitCode: 1, command: 'check', ok: false, reasonCode: 'unsafe-output-dir' };
  }
  if (input.heldOutArg) {
    const heldPort = createFileHeldOutInputPort({ path: resolve(input.cwd, input.heldOutArg), repoRoot, targetRoots });
    const loaded = await heldPort.load();
    if (loaded.status !== 'available') {
      input.err(`check failed: held-out loader returned ${loaded.reasonCode}`);
      return { exitCode: 1, command: 'check', ok: false, reasonCode: loaded.reasonCode };
    }
  }
  const embedDir = stringFlag(input.flags, 'embed-dir');
  const rerankDir = stringFlag(input.flags, 'rerank-dir');
  if (embedDir && !statSync(resolve(input.cwd, embedDir), { throwIfNoEntry: false })?.isDirectory()) {
    input.err('check failed: --embed-dir missing');
    return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-embed-dir' };
  }
  if (rerankDir && !statSync(resolve(input.cwd, rerankDir), { throwIfNoEntry: false })?.isDirectory()) {
    input.err('check failed: --rerank-dir missing');
    return { exitCode: 1, command: 'check', ok: false, reasonCode: 'missing-rerank-dir' };
  }
  input.out(`check ok: model=${input.modelId} out=${input.outDir}${input.heldOutArg ? ' held-out=valid' : ''}`);
  return { exitCode: 0, command: 'check', ok: true };
}

export async function runRegradeSubcommand(input: {
  readonly cwd: string;
  readonly flags: Readonly<Record<string, string | boolean>>;
  readonly outDir: string;
  readonly targetWorkspace: string | undefined;
  readonly heldOutArg: string | undefined;
  readonly secrets: readonly string[];
  readonly behaviorCases?: readonly QuestionEvaluationCaseV1[];
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}): Promise<QuestionEvalCommandResult> {
  const campaignJsonPath = stringFlag(input.flags, 'campaign');
  const adjudicationsPath = stringFlag(input.flags, 'adjudications');
  const ragasArg = stringFlag(input.flags, 'ragas');
  const translationsArg = stringFlag(input.flags, 'translations');
  if (!campaignJsonPath || !adjudicationsPath) {
    input.err('regrade requires --campaign <json> and --adjudications <json>');
    return { exitCode: 1, command: 'regrade', ok: false, reasonCode: 'invalid-args' };
  }
  const repoRoot = await safeRealpath(input.cwd);
  const targetRoots = input.targetWorkspace ? [await safeRealpath(input.targetWorkspace)] : [];
  if (!assertSafeOutDir(input.outDir, repoRoot, targetRoots)) {
    input.err('regrade failed: --out directory must be outside repository and target workspace roots');
    return { exitCode: 1, command: 'regrade', ok: false, reasonCode: 'unsafe-output-dir' };
  }
  const heldOutPort = input.heldOutArg ? createFileHeldOutInputPort({ path: resolve(input.cwd, input.heldOutArg), repoRoot, targetRoots }) : undefined;
  try {
    const outcome = await regradeLiveQuestionCampaign({
      campaignJsonPath: resolve(input.cwd, campaignJsonPath),
      adjudicationsPath: resolve(input.cwd, adjudicationsPath),
      outDir: input.outDir,
      ...(ragasArg ? { ragasPath: resolve(input.cwd, ragasArg) } : {}),
      ...(translationsArg ? { translationsPath: resolve(input.cwd, translationsArg) } : {}),
      ...(input.behaviorCases ? { behaviorCases: input.behaviorCases } : {}),
      ...(heldOutPort ? { heldOutInputPort: heldOutPort } : {}),
      secrets: input.secrets,
    });
    input.out(`regrade ok: json=${outcome.jsonPath} html=${outcome.htmlPath}`);
    return { exitCode: 0, command: 'regrade', ok: true, outcome };
  } catch (error) {
    const message = formatSafeError(error, input.secrets);
    input.err(`regrade failed: ${message}`);
    return { exitCode: 1, command: 'regrade', ok: false, reasonCode: message };
  }
}

export async function runMergeRagasSubcommand(input: {
  readonly cwd: string;
  readonly flags: Readonly<Record<string, string | boolean>>;
  readonly outDir: string;
  readonly targetWorkspace: string | undefined;
  readonly secrets: readonly string[];
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}): Promise<QuestionEvalCommandResult> {
  const campaignJsonPath = stringFlag(input.flags, 'campaign');
  const ragasPath = stringFlag(input.flags, 'ragas');
  const translationsPath = stringFlag(input.flags, 'translations');
  if (!campaignJsonPath || (!ragasPath && !translationsPath)) {
    input.err('merge-ragas requires --campaign <json> and at least --ragas <json> or --translations <json>');
    return { exitCode: 1, command: 'merge-ragas', ok: false, reasonCode: 'invalid-args' };
  }
  const repoRoot = await safeRealpath(input.cwd);
  const targetRoots = input.targetWorkspace ? [await safeRealpath(input.targetWorkspace)] : [];
  if (!assertSafeOutDir(input.outDir, repoRoot, targetRoots)) {
    input.err('merge-ragas failed: --out directory must be outside repository and target workspace roots');
    return { exitCode: 1, command: 'merge-ragas', ok: false, reasonCode: 'unsafe-output-dir' };
  }
  try {
    const outcome = await mergeRagasIntoLiveCampaign({
      campaignJsonPath: resolve(input.cwd, campaignJsonPath),
      ...(ragasPath ? { ragasPath: resolve(input.cwd, ragasPath) } : {}),
      ...(translationsPath ? { translationsPath: resolve(input.cwd, translationsPath) } : {}),
      outDir: join(input.outDir),
      secrets: input.secrets,
    });
    input.out(`merge-ragas ok: json=${outcome.jsonPath} html=${outcome.htmlPath}`);
    return { exitCode: 0, command: 'merge-ragas', ok: true, outcome };
  } catch (error) {
    const message = formatSafeError(error, input.secrets);
    input.err(`merge-ragas failed: ${message}`);
    return { exitCode: 1, command: 'merge-ragas', ok: false, reasonCode: message };
  }
}

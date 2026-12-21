/** Connect the pinned Studio store to the existing UC-01 production assessor. */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { supportsGroqTriage } from '../uc01/triage-groq.ts';
import { productionDependencies } from '../uc01/compose.ts';
import { sha256Text, type Intake } from '../uc01/contracts.ts';
import { createUC01ProductionAssessor } from '../uc01/real-production.ts';
import { createUC01RealModelAdapter } from '../uc01/real-model.ts';
import { matchesStore } from './issue-pilot-checkout.ts';
import type { PilotBudget } from './issue-pilot-budget.ts';
import type { Investigation } from './issue-pilot-assessment.ts';
import type { Assess } from './issue-pilot-admission.ts';
import type { IssueSource } from './issue-pilot-import.ts';

interface Options extends Pick<IssueSource, 'source' | 'revision' | 'repositoryId' | 'commit'> {
  readonly budget: PilotBudget;
  readonly storeRoot: string;
  readonly apiKey: string;
  readonly model: string;
  readonly onDiagnostic?: (reason: string, field: string) => void;
  readonly permitsText: (text: string) => boolean;
}

// Owner cost units count tokens. Only the shared budget computes monetary charges.
const pricing = { pricingId: 'pilot-tokens-v1', inputRate: 1, outputRate: 1, denominator: 1 };
const ceiling = { pricingId: pricing.pricingId, inputTokens: 32768, outputTokens: 4096, totalTokens: 36864, costUnits: 36864 };

export function createLiveInvestigation({ budget, source, storeRoot, apiKey, model, permitsText, onDiagnostic, revision, repositoryId, commit }: Options): {
  investigation: Investigation;
  assess: Assess;
} {
  const groq = supportsGroqTriage(model);
  if ((!groq && !/^gemini-[a-z0-9.-]+$/u.test(model)) || !apiKey.trim() || typeof permitsText !== 'function') throw Error('UC01 provider unavailable');
  budget.check(model);
  // Only bounded investigations can resume, once, within this pilot window.
  const pending = new Map<string, Map<string, string>>();
  function compose({ invocation, context }: Intake, signal: AbortSignal, repair = false) {
    signal.throwIfAborted();
    if (context.repositoryId !== repositoryId || context.workspaceId !== commit || context.repositorySnapshotDigest !== revision || !matchesStore(source, revision))
      throw Error('UC01 stale registration');
    const snapshotManifest = new Map(
      readdirSync(source).map(path => [
        path,
        createHash('sha256')
          .update(readFileSync(join(source, path)))
          .digest('hex'),
      ]),
    );
    const verifySnapshot = async () => !signal.aborted && !budget.signal.aborted && matchesStore(source, revision);
    const excerptStore = context.continuation ? pending.get(context.taskId) : new Map<string, string>();
    if (!excerptStore) throw Error('UC01 continuation expired');
    if (context.continuation) pending.delete(context.taskId);
    for (const entry of context.evidenceRegistry) {
      if (entry.kind === 'reporter') excerptStore.set(entry.safeExcerptRef, invocation.issue.originalReport);
      if (entry.kind === 'answer') {
        const answer = invocation.answers.find(a => a.questionId === entry.questionId);
        if (answer) excerptStore.set(entry.safeExcerptRef, answer.text);
      }
    }
    const modelAdapter = createUC01RealModelAdapter({
      groq,
      gemini: !groq,
      pilot: true,
      pilotFiles: [...snapshotManifest.keys()].sort(),
      repair: repair && !context.continuation,
      apiKey,
      model,
      pricing,
      endpoint: groq ? undefined : 'https://generativelanguage.googleapis.com/v1beta/models',
      responseLanguage: 'en',
      maxInputTokens: ceiling.inputTokens,
      maxOutputTokens: ceiling.outputTokens,
      permitsText,
      ...(onDiagnostic ? { onDiagnostic, diagnosticContext: context } : {}),
      async meter(timeout, send) {
        const parent = AbortSignal.any([signal, timeout]);
        await budget.dispatch(model, { input: ceiling.inputTokens, output: ceiling.outputTokens }, parent, async stop => ({ value: undefined, usage: await send(stop) }));
      },
    });
    const result = createUC01ProductionAssessor({
      binding: context,
      catalogDigest: sha256Text(JSON.stringify(context.catalog)),
      limits: context.limits,
      pricing,
      ceiling,
      repoRoot: source,
      storeRoot,
      report: invocation.issue.originalReport,
      excerptStore,
      verifySnapshot,
      snapshotManifest,
      modelAdapter,
    });
    if (result.status !== 'ready') throw Error('UC01 composition refused');
    return { assessor: result.assessor, excerptStore };
  }
  return {
    investigation: {
      provenance: 'real',
      open(input, signal) {
        const { assessor, excerptStore } = compose(input, signal);
        if (!input.context.continuation) {
          if (pending.size >= 32) {
            const oldest = pending.keys().next();
            if (!oldest.done) pending.delete(oldest.value);
          }
          pending.set(input.context.taskId, excerptStore);
        }
        return productionDependencies(assessor);
      },
    },
    assess: (invocation, context, signal, onCitations) => compose({ invocation, context }, signal, true).assessor.assessIssue(invocation, context, onCitations),
  };
}

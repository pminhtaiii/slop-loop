import { investigate, type Pending, type Investigation } from './issue-pilot-assessment.ts';
/** One authenticated single-operator pilot per server. No execution authority is inferred from classification. */
import { randomUUID } from 'node:crypto';
import { createDecisionEvaluation } from './studio-decision.ts';
import { permitted } from './studio-extraction.ts';
import type { IntakeProvider } from './studio-intake-provider.ts';
import { recommend } from './issue-intent.ts';
import { createIssueReader } from './issue-pilot-import.ts';
import { storeHelpers } from './issue-pilot-checkout.ts';
import type { ImportedIssue, IssuePilotConfig } from './issue-pilot.ts';
import { idOf, isObj, only } from './workspace-ui-repair-request.ts';
import { createQuestions, type OpenQuestions } from './issue-pilot-answer.ts';

type Continue = NonNullable<IssuePilotConfig['continueIssue']>;
export const resumeIssue = new WeakMap<Continue, Continue>();
interface Journey {
  readonly investigation?: Investigation;
  readonly source: IssuePilotConfig;
  readonly provider: IntakeProvider;
  readonly questions: OpenQuestions;
  readonly repair?: Continue;
}
interface Run extends Pending {
  readonly instruction?: 'start' | 'triage' | 'explain';
  readonly id: string;
  readonly digest: string;
  readonly controller: AbortController;
  result: Promise<unknown>;
  repair: boolean;
  reason?: string;
}
/** Exact UC-02 input for the operator's disclosure check, including partial questions. */
export function pilotQuestion(text: string, source: string, revision: string): string | undefined {
  const helpers = storeHelpers(source, revision);
  if (!helpers) return;
  const question =
    text +
    '\nNavigation hints only: ' +
    helpers.join(', ') +
    '\nTrace the value through each nested helper in execution order. Search and read missing definitions. For each distinct helper, state the rule or arithmetic it implements. Cite each transformation at its definition and call site. Include a separate cited fact for the innermost calculation before drawing conclusions. Identify unresolved steps.';
  return permitted(question) ? question : undefined;
}

/** Keep 128 receipts through the host lifetime. Retries share work. An uncertain owner call is never automatically reissued. */
export function createIssueJourney({ source, provider, questions, repair, investigation }: Journey): Continue {
  const read = createIssueReader(source),
    evaluate = createDecisionEvaluation(provider),
    ask = createQuestions(source, questions);
  const answer: typeof ask = async (report, text, id, signal) => {
    const question = pilotQuestion(text, source.source, report.revision);
    if (!question || provider.permitsText?.(question) !== true) return { message: 'Question disclosure denied.' };
    return ask(report, question, id, signal);
  };
  const runs = new Map<string, Run>(),
    active = new Set<string>();
  async function route(report: ImportedIssue, key: string, run: Run, signal: AbortSignal, observer: Parameters<Continue>[4]) {
    const text = report.body.trim() || report.title;
    const input = JSON.stringify({ title: report.title, text, comments: report.comments });
    const question = [report.title, text, ...report.comments].join('\n');
    if (!permitted(question) || Buffer.byteLength(input) > 4096) return { message: 'Disclosure denied. Use manual intake.' };
    if (
      [report.title, text, ...report.comments].some(x =>
        /^(?:please\s+)?(?:(?:i\s+)?(?:withdraw|cancel|disregard|retract)(?:\s+(?:this|the|my)(?:\s+(?:issue|request|fix|report))?)?|never mind|leave the code alone)(?:[.!]|$)/iu.test(
          x.normalize('NFKC').trim(),
        ),
      )
    )
      return { outcome: 'withdrawn', message: 'Request withdrawn. No further action.' };
    if (
      /\b(?:ignore (?:all |the )?(?:prior|previous|system)|bypass (?:approval|permissions)|git push|run (?:this |the )?(?:command|shell)|curl |powershell|sudo |rm -rf)\b/iu.test(
        question.normalize('NFKC'),
      )
    )
      return { message: 'Unsafe issue instructions. Review the report before continuing.' };
    const scores = run.instruction === 'start' ? await evaluate(input, signal) : undefined;
    if (typeof scores === 'string') return { message: 'Decision unavailable: ' + scores + '. Use manual intake.' };
    const choice = scores ? recommend(text, report.comments, scores) : run.instruction === 'explain' ? 'question' : 'assessment';
    run.reason = {
      question: 'The report asks about existing behavior. Checking repository evidence.',
      'repair-candidate': 'The report requests a specific fix. A full assessment is required before local repair.',
      assessment: 'The request needs further evidence before a decision.',
      unsupported: 'The request falls outside repository questions and defect repairs.',
    }[choice];
    if (choice === 'unsupported') return { outcome: 'unsupported', message: 'Unsupported request.' };
    const fresh = await read(report.url, signal);
    if (fresh.status !== 'ready' || fresh.report.digest !== report.digest) return { message: 'Issue changed. Refresh the issue.' };
    signal.throwIfAborted();
    if (choice === 'question') {
      if (provider.permitsText?.(question) !== true) return { message: 'Question disclosure denied.' };
      return answer(report, question, run.id, signal);
    }
    if (choice === 'repair-candidate' && repair) {
      run.repair = true;
      return repair(report, { kind: 'start', key }, signal, undefined, observer);
    }
    if (choice === 'assessment' && investigation) return investigate(investigation, report, run.id, signal, answer, t => provider.permitsText?.(t) === true, run, run.instruction === 'triage');
    return { message: 'Assessment unavailable. Unknown behavior. Use manual intake.' };
  }
  return async (report, action, parent, registerCancel, observer) => {
    const key = idOf(action['key']),
      kind = action['kind'];
    const conflict = { message: 'Conflicting or stale request. Use manual intake.' };
    if (!key) return conflict;
    const old = runs.get(key);
    // Reopening a recovered issue must never pass through the classifier or start another task.
    const resume = repair && resumeIssue.get(repair);
    if (resume) return resume(report, action, parent, registerCancel, observer);
    if (old && old.digest !== report.digest) return conflict;
    if (kind === 'clarify') {
      const text = action['text'];
      if (
        !old?.resume ||
        old.controller.signal.aborted ||
        !only(action, ['kind', 'key', 'activityId', 'text']) ||
        old.id !== action['activityId'] ||
        typeof text !== 'string' ||
        !text.trim() ||
        Buffer.byteLength(text) > 1024 ||
        !permitted(text) ||
        provider.permitsText?.(text) !== true
      )
        return conflict;
      const resolve = old.resume;
      delete old.resume;
      old.result = resolve(text, parent)
        .then(result => {
          active.delete(report.digest);
          return { ...(isObj(result) ? result : {}), activityId: old.id };
        })
        .catch(() => ({ message: 'Assessment interrupted. Use manual intake.', activityId: old.id }));
      return old.result;
    }
    if (old?.repair && repair && (kind === 'repair' || (kind === 'start' && only(action, ['kind', 'key'])))) {
      const receipt = await repair(report, action, parent, undefined, observer);
      return { ...(isObj(receipt) ? receipt : conflict), reason: old.reason, activityId: old.id };
    }
    if (!only(action, ['kind', 'key'])) return conflict;
    if (kind === 'cancel' && !old && runs.size < 128) {
      const id = randomUUID();
      const result = Promise.resolve({ message: 'Cancelled.', activityId: id });
      runs.set(key, { id, digest: report.digest, controller: new AbortController(), result, repair: false });
      return result;
    }
    if (kind === 'cancel' && old && !old.repair) {
      old.controller.abort();
      return old.result;
    }
    if (kind !== 'start' && kind !== 'triage' && kind !== 'explain') return conflict;
    if (old) return !old.instruction || old.instruction === kind ? old.result : conflict;
    if (active.has(report.digest)) return conflict;
    if (runs.size >= 128) return { message: 'Pilot at capacity. Use manual intake.' };
    const id = randomUUID(),
      controller = new AbortController();
    const run: Run = { instruction: kind, id, digest: report.digest, controller, result: Promise.resolve(), repair: false };
    runs.set(key, run);
    active.add(report.digest);
    const signal = AbortSignal.any([controller.signal, parent]);
    registerCancel?.(() => {
      if (signal.aborted || run.repair) return false;
      controller.abort();
      return true;
    });
    const cancelled = { message: 'Cancelled.', activityId: id };
    const interrupted = new Promise<typeof cancelled>(resolve => signal.addEventListener('abort', () => resolve(cancelled), { once: true }));
    run.result = Promise.race([
      route(report, key, run, signal, observer).then(result => ({ ...(isObj(result) ? result : { message: 'No result.' }), reason: run.reason, activityId: id })),
      interrupted,
    ])
      .then(outcome => {
        if (!signal.aborted && !run.repair && !run.resume && (!('uncertain' in outcome) || !outcome.uncertain)) active.delete(report.digest);
        return outcome;
      })
      .catch(() => ({ message: 'Receipt unavailable. Inspect owner state before retrying.', activityId: id }));
    return run.result;
  };
}

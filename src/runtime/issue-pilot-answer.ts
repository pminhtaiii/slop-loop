/** Validate a UC-02 operation and project only cited lines from the registered store. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { validateQuestionResult } from '../contracts/questions/validation.ts';
import { computeFileDigest, containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { sameBinding } from '../foundation/question-repository-primitives.ts';
import { createIssueReader } from './issue-pilot-import.ts';
import { matchesStore } from './issue-pilot-checkout.ts';
import type { ImportedIssue, IssuePilotConfig } from './issue-pilot.ts';
import type { QuestionService } from './question-service-types.ts';
import { idOf, isObj } from './workspace-ui-repair-request.ts';

export interface QuestionOwner {
  readonly binding: RepositoryBindingV1;
  readonly service: Pick<QuestionService, 'command' | 'operation'>;
  readonly configDigest: string;
  readonly profileId: string;
}
export type OpenQuestions = (report: ImportedIssue) => Promise<QuestionOwner>;
function snapshot(root: string, revision: string) {
  if (!matchesStore(root, revision)) throw Error('Changed source');
  const files = new Map(
    ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'].map(path => {
      const bytes = readFileSync(join(root, path));
      return [path, { digest: computeFileDigest(bytes), lines: bytes.toString().trimEnd().split(/\r?\n/u) }] as const;
    }),
  );
  const generation = computeCanonicalSha256([...files].map(([name, f]) => name + '\0' + f.digest + '\n').join(''));
  return { files, generation };
}
interface Answer {
  outcome?: 'answered';
  message: string;
  details?: string;
  sources?: { label: string; excerpt: string }[];
  uncertain?: boolean;
}
/** Share the lazy read-only owner for this registered generation. Unknown receipts block new work until manual reconciliation. */
export function createQuestions(source: IssuePilotConfig, open: OpenQuestions): (report: ImportedIssue, question: string, activityId: string, signal: AbortSignal) => Promise<Answer> {
  const readIssue = createIssueReader(source);
  let owner: Promise<QuestionOwner> | undefined;
  return async (report: ImportedIssue, question: string, activityId: string, signal: AbortSignal) => {
    const opening = (owner ??= open(report));
    const ready = await opening.catch(() => {
      if (owner === opening) owner = undefined;
      return undefined;
    });
    if (!ready) return { message: 'Question owner unavailable. Retry with a fresh submission.' };
    const { binding, service, configDigest, profileId } = ready;
    signal.throwIfAborted();
    if (snapshot(source.source, report.revision).generation !== binding.revisionDigest) return { message: 'Question index generation mismatch.' };
    const session = await service.command({ kind: 'create-session', idempotencyKey: 'session-' + activityId, input: {} });
    if (!session.ok || !isObj(session.value)) return { message: 'Question session unavailable.' };
    const sessionId = idOf(session.value['sessionId']);
    if (!sessionId || session.value['status'] !== 'created') return { message: 'Question session unconfirmed.' };
    signal.throwIfAborted();
    const fresh = await readIssue(report.url, signal);
    if (fresh.status !== 'ready' || fresh.report.digest !== report.digest) return { message: 'Issue changed. Refresh the issue.' };
    signal.throwIfAborted();
    const start = await service.command({
      kind: 'start-task',
      sessionId,
      idempotencyKey: 'question-' + activityId,
      input: { question, profileId, repositoryId: binding.repositoryId, expectedSessionVersion: session.value['sessionVersion'] },
    });
    if (!start.ok || !isObj(start.value) || start.value['sessionId'] !== sessionId) return { message: 'Question not admitted.', uncertain: true };
    const operationId = idOf(start.value['operationId']),
      taskId = idOf(start.value['taskId']);
    if (!operationId || !taskId) return { message: 'Receipt unavailable. Inspect owner state.', uncertain: true };
    const version = start.value['sessionVersion'];
    const cancel = () => {
      void service.command({ kind: 'cancel', sessionId, taskId, idempotencyKey: 'cancel-' + activityId, input: { expectedSessionVersion: version } }).catch(() => undefined);
    };
    if (signal.aborted) cancel();
    signal.throwIfAborted();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const read = async () => service.operation(operationId, true);
      const op = await read().catch(() => {
        signal.throwIfAborted();
        return read();
      });
      signal.throwIfAborted();
      if (
        !op.ok ||
        !isObj(op.value) ||
        op.value['operationId'] !== operationId ||
        op.value['sessionId'] !== sessionId ||
        op.value['taskId'] !== taskId ||
        op.value['status'] !== 'completed' ||
        op.value['configDigest'] !== configDigest
      )
        return { message: 'Owner result unavailable. Inspect owner state.', uncertain: true };
      const result = validateQuestionResult(op.value['result']);
      if (!result.ok || result.value.kind !== 'answered') return { message: 'Unsupported answer or insufficient evidence.' };
      const { identity, claims, citations, limitations } = result.value;
      const { files, generation } = snapshot(source.source, report.revision);
      if (identity.sessionId !== sessionId || identity.taskId !== taskId || identity.configDigest !== configDigest || !sameBinding(binding, identity.binding) || generation !== binding.revisionDigest)
        return { message: 'Question index generation mismatch.' };
      const sources = [];
      for (const c of citations) {
        const file = files.get(c.path);
        if (!file || file.digest !== c.originalByteDigest || c.range.endLine > file.lines.length) return { message: 'Citation unavailable at this revision.' };
        sources.push({ label: c.path + ':' + c.range.startLine + '–' + c.range.endLine, excerpt: file.lines.slice(c.range.startLine - 1, c.range.endLine).join('\n') });
      }
      const details = [...claims.map(c => (c.kind === 'inference' ? 'Inference: ' : '') + c.text), ...limitations].join('\n');
      if (!sources.length || containsProtectedContent(details)) return { message: 'Unsupported answer or insufficient evidence.' };
      return { outcome: 'answered', message: 'Repository answer', details, sources };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  };
}

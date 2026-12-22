/** Retain only bounded, already-admitted source spans in this live server. Never resolve browser-supplied paths. */
import type { GeminiObservedRequestV1, GeminiObservedContextV1 } from './question-provider-gemini.ts';
import { validateQuestionIdentity } from '../contracts/questions/validation.ts';

export interface StudioExcerpts {
  bindTarget(root: string, owner: typeof fetch, selected: typeof fetch): void;
  accepts(selected: typeof fetch): boolean;
  observe(event: GeminiObservedRequestV1): void;
  read(raw: unknown, sid: string, task: string | null, id: string, path: string, start: number, end: number): string | undefined;
}

export function createStudioExcerpts(embedded?: { root: string; owner: typeof fetch }): StudioExcerpts {
  const local = new WeakSet<typeof fetch>();
  const spans = new Map<string, GeminiObservedContextV1>();
  function key(id: GeminiObservedRequestV1['identity'], evidenceId: string) {
    return JSON.stringify([
      id.sessionId,
      id.taskId,
      id.runId,
      id.questionId,
      id.binding.revisionDigest,
      id.binding.repositoryId,
      id.binding.workspaceId,
      id.binding.policyDigest,
      id.configDigest,
      evidenceId,
    ]);
  }
  return {
    bindTarget(root, owner, selected) {
      if (embedded && root === embedded.root && owner === embedded.owner) local.add(selected);
    },
    accepts: selected => local.has(selected),
    observe({ identity, contexts }: GeminiObservedRequestV1) {
      for (const span of contexts) {
        if (span.excerpt.length > 32768) continue;
        spans.set(key(identity, span.evidenceId), span);
        if (spans.size > 128) {
          const oldest = spans.keys().next();
          if (!oldest.done) spans.delete(oldest.value);
        }
      }
    },
    read(raw: unknown, sid: string, task: string | null, id: string, path: string, start: number, end: number) {
      const identity = validateQuestionIdentity(raw);
      if (!identity.ok || identity.value.sessionId !== sid || identity.value.taskId !== task) return;
      const span = spans.get(key(identity.value, id));
      if (!span || span.path !== path || start < span.startLine || end > span.endLine || end < start || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return;
      const lines = span.excerpt.split(/\r?\n/u);
      if (lines.length < end - span.startLine + 1) return;
      return lines.slice(start - span.startLine, end - span.startLine + 1).join('\n');
    },
  };
}

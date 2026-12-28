import type { IncomingMessage } from 'node:http';
import type { ProjectLibrary } from './project-library.ts';
import type { createClassifier } from './studio-routing.ts';
import { explicitRepair } from './studio-routing.ts';
import { requestedSource } from './studio-source-choice.ts';
import { surveySource, type Source } from './task-start-source.ts';
import { previewStart, type Preview } from './task-start-preview.ts';
import { containsCredential } from './project-source.ts';

export type LocalStart = Preview | { status: 'manual' | 'held' } | { status: 'choose' | 'missing-main'; choices: readonly Source[] };
interface Request {
  readonly library: ProjectLibrary;
  readonly req: IncomingMessage;
  readonly selection: string;
  readonly requestId: string;
  readonly instruction: string;
  readonly signal: AbortSignal;
  readonly classify: ReturnType<typeof createClassifier>['local'];
  readonly activityId: string;
}
export async function suggestSource({ req, library, selection, requestId, instruction, signal, classify, activityId }: Request): Promise<LocalStart> {
  const policy = library.localDelivery;
  const caller = req.headers['x-studio-caller'] ?? '';
  const project = await library.resolve(req, selection);
  if (!project || typeof caller !== 'string' || signal.aborted || !policy?.permitted()) return { status: 'held' };
  if (!explicitRepair(instruction) || containsCredential(instruction)) return { status: 'manual' };
  const [resolve, answer] = await Promise.all([
    surveySource(project).then(async resolve => {
      await policy.inspected?.();
      return resolve;
    }),
    classify(instruction, activityId, signal),
  ]);
  const choice = requestedSource(instruction, answer);
  if (!choice || signal.aborted || !policy.permitted()) return { status: 'manual' };
  const result = await resolve(choice);
  if (result.status !== 'resolved') return result;
  return previewStart({ library, selection, caller, requestId, project, instruction }, result).preview;
}

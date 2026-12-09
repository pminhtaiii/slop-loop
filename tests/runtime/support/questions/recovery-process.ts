/** Controlled host boundary for distinct-process crash tests; never makes network calls or executes Python. */
import { appendFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createQuestionStore } from '../../../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../../../src/runtime/question-service.ts';
import type { QuestionRuntimeHost, QuestionService } from '../../../../src/runtime/question-service-types.ts';
import { computeCanonicalSha256 } from '../../../../src/contracts/foundation/uc03.ts';

function crashAt(root: string, stage: string): never {
  writeFileSync(join(root, 'checkpoint.json'), JSON.stringify({ stage, pid: process.pid }));
  process.kill(process.pid, 'SIGKILL');
  throw new Error('UNREACHABLE_AFTER_SIGKILL');
}

export function recoveryHost(root: string, crashStage = ''): QuestionRuntimeHost {
  const digest = computeCanonicalSha256;
  const binding = { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest('revision'), policyDigest: digest('policy') };
  return {
    repositoryIds: ['repo'],
    providerId: 'controlled',
    modelId: 'scripted',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    tier: 'controlled',
    binding: id => (id === 'repo' ? binding : undefined),
    configurationDigest: profile => digest({ profile, model: 'scripted' }),
    close: async () => undefined,
    async run(request) {
      const call = request.budget.reserveModelCall(10);
      if (!call.ok) throw new Error('CONTROLLED_ACCOUNTING_BLOCKED');
      await call.value.execute(
        async () => {
          await appendFile(join(root, 'dispatches.txt'), 'dispatch\n');
          if (crashStage === 'dispatch') crashAt(root, 'dispatch');
          return true;
        },
        () => {
          if (crashStage === 'response') crashAt(root, 'response');
          return { kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } };
        },
      );
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          kind: 'insufficient-evidence',
          usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
          explanation: 'Controlled fixture needs more evidence.',
          claims: [],
          citations: [],
          limitations: [],
        },
        retrieval: null,
      };
    },
  };
}
export async function recoveryService(root: string, stage = '', onCheckpoint?: (event: string) => void): Promise<QuestionService> {
  const store = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  return createQuestionService({
    store,
    host: recoveryHost(root, stage),
    maxOperationsPerSession: 50,
    maxTasksPerSession: 10,
    maxOperationMs: 10000,
    checkpoint: async (event, core) => {
      onCheckpoint?.(event);
      const row = core?.task?.budget.reservations.at(-1);
      if (
        event === stage ||
        (stage === 'reservation' && event === 'ledger' && row?.kind === 'model-call' && row.status === 'running') ||
        (stage === 'settlement' && event === 'ledger' && row?.kind === 'model-call' && row.status === 'settled')
      )
        crashAt(root, stage);
    },
  });
}
async function child(root: string, stage: string): Promise<void> {
  const service = await recoveryService(root, stage);
  const created = await service.command({ kind: 'create-session', idempotencyKey: 'session-key', input: {} });
  if (!created.ok) throw new Error('CONTROLLED_SESSION_UNAVAILABLE');
  const sessionId = (created.value as { sessionId: string }).sessionId;
  const request = { kind: 'start-task' as const, sessionId, idempotencyKey: 'ask-1', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain the flow' } };
  const accepted = await service.command(request);
  if (!accepted.ok) throw new Error('CONTROLLED_ACCEPTANCE_UNAVAILABLE');
  writeFileSync(join(root, 'receipt.json'), JSON.stringify({ request, receipt: accepted.value, pid: process.pid }));
  await service.drain();
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2],
    stage = process.argv[3];
  if (!root || !stage) throw new TypeError('Missing controlled crash arguments');
  await child(root, stage);
}

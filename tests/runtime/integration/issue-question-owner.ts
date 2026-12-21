import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { QuestionService } from '../../../src/runtime/question-service-types.ts';
interface Stats {
  cancels: number;
  starts: number;
  reads: number;
}
export function questionOwner(source: string, stats: Stats): ReturnType<typeof open> {
  return open(source, stats);
}
function open(source: string, stats: Stats) {
  const options = { stale: false, unsupported: false, missing: false, lost: false, lostStart: false, wait: async (): Promise<void> => undefined, deciding: async (): Promise<void> => undefined };
  const files = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
  const digest = (name: string) => computeFileDigest(readFileSync(join(source, name)));
  const revisionDigest = computeCanonicalSha256(files.map(name => name + '\0' + digest(name) + '\n').join(''));
  const configDigest = computeCanonicalSha256('config');
  const binding = { repositoryId: 'store', workspaceId: 'ws', revisionDigest, policyDigest: configDigest };
  const citations = files
    .slice(0, 3)
    .map((path, i) => ({ path, evidenceId: 'ref' + i, originalByteDigest: digest(path), excerptDigest: configDigest, range: { startLine: 1, endLine: [2, 10, 5][i] } }));
  const service: Pick<QuestionService, 'command' | 'operation'> = {
    async command(c) {
      if (c.kind === 'create-session') return { ok: true, value: { sessionId: 'session', sessionVersion: 1, status: 'created' } };
      if (c.kind === 'cancel') {
        stats.cancels++;
        return { ok: true, value: {} };
      }
      if (c.kind !== 'start-task') throw Error('unexpected');
      stats.starts++;
      if (options.lostStart) throw Error('lost');
      return { ok: true, value: { sessionId: 'session', taskId: 'task', operationId: 'operation', sessionVersion: 2, status: 'accepted' } };
    },
    async operation() {
      stats.reads++;
      await options.wait();
      if (options.lost) {
        options.lost = false;
        throw Error('lost');
      }
      return {
        ok: true,
        value: {
          operationId: 'operation',
          sessionId: 'session',
          taskId: 'task',
          status: 'completed',
          examinedBinding: binding,
          configDigest,
          result: {
            schemaVersion: 'repository-question/1',
            identity: { sessionId: 'session', taskId: 'task', runId: 'run', questionId: 'question', binding, configDigest },
            usage: { status: 'missing' },
            kind: 'answered',
            claims: [
              {
                claimId: 'total',
                text: 'Checkout applies SAVE10 twice, during pricing and again in checkout.',
                kind: 'observation',
                evidence: options.unsupported ? [] : citations.map(({ evidenceId, range }) => ({ evidenceId, range })),
              },
            ],
            citations: options.missing ? [] : citations,
            limitations: [],
          },
        },
      };
    },
  };
  return { options, binding, configDigest, service };
}

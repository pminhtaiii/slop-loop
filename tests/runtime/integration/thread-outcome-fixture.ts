import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { extract, high } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

export function outcomeFixture(status = 'completed'): ReturnType<typeof setup> {
  return setup(status);
}
async function setup(status: string) {
  const actions: string[] = [];
  const taskId = 'task1',
    runId = 'run1';
  const digest = 'sha256:' + 'a'.repeat(64);
  let approved = false,
    done = false;
  const steps = [
    ['patch_applied', 'Patch applied'],
    ['verification_completed', 'All verification checks passed'],
    ['review_completed', 'Reviewer accepted patch'],
    ['task_completed', 'Task completed with current evidence'],
  ];
  const snapshot = () => ({
    id: 'exp1',
    taskId,
    runId,
    version: done ? 2 : 1,
    status: done ? status : 'waiting-approval',
    submission: { repositoryId: 'calc', checkSetId: 'unit' },
    control: { taskVersion: 2, controlVersion: approved ? 2 : 1 },
    milestones: [
      { kind: 'plan_proposed', summary: 'Correct subtraction', outcome: 'info' },
      ...(done ? [{ kind: 'plan_approved', summary: 'Plan approved', outcome: 'success' }] : []),
      ...(done ? steps.map(([kind, summary, outcome]) => ({ kind, summary, outcome: outcome ?? 'success' })) : []),
    ],
    workflowReport: done ? { diff: { changedFiles: ['calc.py'], patch: '- return a+b\n+ return a-b' } } : null,
  });
  const result = (data: unknown) => Response.json({ ok: true, result: data });
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/catalog') return Response.json({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (init?.method === 'POST') actions.push(path.split('/').at(-1) ?? '');
    if (path.endsWith('/approval'))
      return result({
        taskId,
        control: { version: approved ? 2 : 1, mode: approved ? 'approved' : 'waiting' },
        presentation: {
          presentationDigest: digest,
          requestVersion: 1,
          page: { pageCount: 1 },
          elements: { action: 'Subtract instead of adding', necessity: 'Incorrect operator', targets: ['calc.py'], consequences: 'Local edit', verificationStatus: 'Check subtraction' },
        },
        inspection: { presentationDigest: digest, pages: ['calc.py'] },
      });
    if (path.endsWith('/decision')) {
      approved = true;
      return result({ outcome: 'ok', eventRef: 'event1' });
    }
    if (path.endsWith('/directions')) return result({ receipt: { receiptRef: 'receipt' }, experiment: snapshot() });
    if (path.endsWith('/continue')) done = true;
    return result(snapshot());
  };
  const policy = { allowed: true, permitsText: () => true, maxCalls: 5, maxTokens: 500000, maxConcurrent: 1, timeoutMs: 5000 };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      targets: {
        current: () => [{ name: 'Calculator', root: realpathSync('.'), revision: 'one', language: 'python', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } }],
        fetchForRoot: () => owner,
      },
      auto: { ...policy, complete: async () => high },
      intake: {
        ...policy,
        complete: async body => {
          const { messages } = JSON.parse(body) as { messages: [unknown, { content: string }] };
          return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extract(messages[1].content)) } }] };
        },
      },
    },
  });
  return { ui, actions, steps };
}

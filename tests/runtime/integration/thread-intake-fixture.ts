import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './studio-intake-fixture.ts';

export function intakeFixture(): ReturnType<typeof setup> {
  return setup();
}
async function setup() {
  const target = { name: 'Billing', root: realpathSync('.'), language: 'python', questionId: 'billing', revision: 'v1', repair: { profileId: 'test', repositoryId: 'billing', checkSetId: 'checks' } };
  const requests: string[] = [];
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const send = (result: unknown) => Response.json({ ok: true, result });
    if (path.endsWith('/capabilities')) return send({ repositoryIds: ['billing'] });
    if (path === '/api/catalog') return send({ profileId: 'test', repositoryIds: ['billing'], checkSetIds: ['checks'] });
    if (init?.method === 'POST') requests.push(path);
    if (path.startsWith('/api/uc01/triage')) {
      const assessed = requests.some(p => p.endsWith('/answers'));
      const unknownDimension = { known: false, evidenceIds: [] };
      const status = assessed ? 'assessed' : 'needs-info';
      return send({
        triageId: 'case1',
        version: assessed ? 2 : 1,
        status,
        citations: [{ kind: 'reporter', id: 'report' }],
        outcome: {
          status,
          assessment: {
            provenance: 'mock',
            severity: { value: 'undetermined', functionality: unknownDimension, affectedUsers: unknownDimension, workaround: unknownDimension },
            classification: { value: 'defect' },
            destination: { value: 'repair' },
            assertions: [{ id: 'a', basis: 'fact', text: 'Subtraction produced eight.', evidenceIds: ['report'] }],
            evidenceIds: ['report'],
            questions: assessed ? [] : [{ id: 'q', text: 'Which result did you expect?' }],
            uncertainties: assessed ? [] : ['Missing expected value.'],
          },
        },
      });
    }
    throw Error('Unexpected dispatch');
  };
  const ui = await startWorkspaceUiServer({ port: 0, token, targetUrl: 'http://127.0.0.1:1', fetch: owner, studio: { targets: { current: () => [target], fetchForRoot: () => owner } } });
  return { ui, target, requests };
}

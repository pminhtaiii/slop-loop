import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { fixture, client, token } from './studio-local-projects.fixture.ts';
import type { RepairInput } from '../../../src/runtime/studio-local-capture.ts';

export async function checkout(requiredFiles = (): readonly string[] => []): Promise<Awaited<ReturnType<typeof open>>> {
  return open(requiredFiles);
}
async function open(requiredFiles: () => readonly string[]) {
  const f = fixture();
  const admitted: RepairInput[] = [];
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      targets: {
        current: () => [],
        fetchForRoot: () => {
          throw Error('no runner');
        },
        localProjects: {
          profileDirectory: join(f.dir, 'profiles'),
          pickFolder: async () => f.root,
          refresh: async () => undefined,
          capture: {
            requiredFiles,
            accept: (input: RepairInput) => {
              admitted.push(input);
            },
          },
        },
      },
    },
  });
  const request = client(ui.url);
  await request('targets', {});
  const { result } = (await (await request('targets')).json()) as { result: { selection: string }[] };
  const selection = result[0]?.selection;
  if (!selection) throw Error('Expected an admitted local checkout');
  const prepare = (key = 'repair-1', caller = 'a') => request('targets', { action: 'prepare', selection, key }, caller);
  return {
    ...f,
    ui,
    admitted,
    prepare,
    close: async () => {
      await ui.close();
      f.cleanup();
    },
  };
}

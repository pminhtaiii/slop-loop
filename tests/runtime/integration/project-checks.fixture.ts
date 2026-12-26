import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { projectFixture, token } from './project-library.fixture.ts';

export async function checksFixture(): Promise<Awaited<ReturnType<typeof projectFixture>>> {
  const f = await projectFixture();
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    fetch: async url => {
      f.requests.push(String(url));
      throw Error('unexpected');
    },
    studio: { projects: { directory: f.directory, pick: async () => f.picks.shift(), checks: ['pytest', 'unittest'] } },
  });
  return {
    ...f,
    url: server.url,
    request: (path, body, caller = 'caller') =>
      fetch(server.url + '/api/' + path, {
        headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
        method: 'POST',
        body: JSON.stringify(body),
      }),
    close: async () => {
      await server.close();
      await f.close();
    },
  };
}

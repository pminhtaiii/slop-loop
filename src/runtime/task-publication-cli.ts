/** Authenticated GitHub.com reads run in the trusted host, outside the project. */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface PublicationHost {
  github(path: string): Promise<unknown>;
}

export const githubHost: PublicationHost = {
  async github(path) {
    const { stdout } = await run('gh', ['api', '--hostname', 'github.com', '--method', 'GET', path], {
      cwd: homedir(),
      timeout: 12000,
      maxBuffer: 512 * 1024,
      windowsHide: true,
      env: { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_DEBUG: '', GH_TOKEN: '', GITHUB_TOKEN: '' },
    });
    return JSON.parse(stdout) as unknown;
  },
};

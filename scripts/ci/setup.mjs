// Shared post-checkout install. The repository-policy job separately verifies release age with fresh metadata.
import { spawnSync } from 'node:child_process';

const started = Date.now();
const windows = process.platform === 'win32';
const install = spawnSync(windows ? 'cmd.exe' : 'pnpm', windows ? ['/d', '/s', '/c', 'pnpm install --frozen-lockfile'] : ['install', '--frozen-lockfile'], {
  stdio: 'inherit',
  windowsHide: true,
});
console.log(`Frozen dependency install took ${Date.now() - started}ms`);
if (install.error) throw install.error;
process.exitCode = install.status ?? 1;

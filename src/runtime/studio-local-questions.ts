/** Bind one UC-02 session transport to an admitted snapshot. Recheck on turns and refuse stale reads. */
import { createHash } from 'node:crypto';
import { readSource, readGit } from './studio-local-files.ts';

export type RefreshQuestions = (
  input: {
    readonly projectId: string;
    readonly revision: string;
    readonly files: Readonly<Record<string, string>>;
  },
  signal: AbortSignal,
) => Promise<{ readonly revision: string; readonly fetch: typeof fetch } | undefined>;

async function source(root: string, projectId: string) {
  const names = (await readGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))
    .split('\0')
    .filter(name => /\.(?:py|pyi|md|rst|toml|txt|cfg|ini|yaml|yml)$/iu.test(name))
    .sort();
  if (names.length > 4096) throw Error('SOURCE_LIMIT');
  const files: Record<string, string> = {};
  let total = 0;
  for (const name of names) {
    const text = await readSource(root, name).catch((err: unknown) => {
      if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return;
      throw err;
    });
    if (text === undefined) continue;
    total += Buffer.byteLength(text);
    if (total > 8 * 1024 * 1024) throw Error('SOURCE_LIMIT');
    files[name] = text;
  }
  if (!Object.keys(files).length) throw Error('EMPTY_SOURCE');
  const revision = createHash('sha256')
    .update(JSON.stringify([projectId, files]))
    .digest('hex');
  return Object.freeze({ projectId, revision, files: Object.freeze(files) });
}

export function localQuestionOwner(root: string, projectId: string, current: () => Promise<boolean>, refresh: RefreshQuestions): typeof fetch {
  let owner: Awaited<ReturnType<RefreshQuestions>>;
  const refused = () => Response.json({ error: 'LOCAL_SOURCE_UNAVAILABLE' }, { status: 409 });
  return async (url, init) => {
    const deadline = AbortSignal.timeout(30_000);
    const signal = init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
    if (signal.aborted) return refused();
    const stopped = Promise.withResolvers<undefined>();
    const abort = () => stopped.resolve(undefined);
    signal.addEventListener('abort', abort, { once: true });
    async function prepare() {
      if (!(await current()) || signal.aborted) return;
      const input = await source(root, projectId);
      if (!(await current()) || signal.aborted) return;
      const turn = init?.method === 'POST' && String(url).endsWith('/turns');
      if (owner && !turn) return owner.revision === input.revision ? owner : undefined;
      const fresh = await refresh(input, signal);
      if (!fresh || signal.aborted || fresh.revision !== input.revision || !(await current())) return;
      return fresh;
    }
    try {
      const ready = await Promise.race([prepare(), stopped.promise]);
      if (!ready || signal.aborted) return refused();
      owner = ready;
    } catch {
      return refused();
    } finally {
      signal.removeEventListener('abort', abort);
    }
    return owner.fetch(url, init);
  };
}

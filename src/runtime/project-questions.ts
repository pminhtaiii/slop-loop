/** Bind a selected session to admitted saved bytes. No repository paths or transport choices come from the caller. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLiveUc02Upstream, type LiveUc02Upstream } from './workspace-ui-live-questions.ts';
import { createHash } from 'node:crypto';
import { untrackedBeforeSetup } from './project-init.ts';
import { absentHead, containsCredential, eligiblePath, readGit, readRegular } from './project-source.ts';
import type { Project } from './project-library.ts';

export interface QuestionSource {
  readonly projectId: string;
  readonly revision: string;
  readonly files: readonly { readonly path: string; readonly text: string }[];
}
export type RefreshQuestions = (source: QuestionSource) => Promise<{ readonly revision: string; readonly fetch: typeof fetch } | undefined>;

async function savedSource(project: Project): Promise<QuestionSource> {
  const { root, head, id } = project;
  const listing = head === absentHead ? await untrackedBeforeSetup(root) : await readGit(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  const names = listing.toString().split('\0').filter(Boolean).sort();
  if (names.length > 10000) throw Error('LIMIT');
  const files = [];
  let remaining = 8 * 1024 * 1024;
  for (const path of names) {
    if (!eligiblePath(path) || !/\.(?:py|pyi|md|rst|txt|toml|ini|cfg|ya?ml|json)$/iu.test(path)) continue;
    const bytes = await readRegular(root, path);
    if (!bytes || bytes.includes(0)) continue;
    if ((remaining -= bytes.length) < 0) throw Error('LIMIT');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (containsCredential(text)) continue;
    files.push({ path, text });
  }
  if (!files.length) throw Error('NO_SOURCE');
  return {
    projectId: id,
    files,
    revision: createHash('sha256')
      .update(JSON.stringify([id, head, files]))
      .digest('hex'),
  };
}

export const projectOwnerLimit = 64;
const disposals = new WeakMap<object, () => void>();
export function projectDisposal(owner?: typeof fetch): (() => void) | undefined {
  return owner && disposals.get(owner);
}

export function projectQuestions(current: () => Promise<Project | undefined>, refresh: RefreshQuestions | undefined): typeof fetch {
  let owner: typeof fetch | undefined;
  let revision: string | undefined;
  let refused = false;
  const transport: typeof fetch = async (url, init) => {
    const post = init?.method === 'POST';
    if (post) {
      const path = new URL(String(url)).pathname;
      const start = path.endsWith('/sessions');
      const turn = path.endsWith('/turns');
      try {
        const project = await current();
        if (!project || !refresh) throw Error('UNAVAILABLE');
        const source = await savedSource(project);
        if (start || turn) {
          const expected = source.revision;
          if ((await current())?.head !== project.head || init.signal?.aborted) throw Error('STALE');
          const binding = await refresh(source);
          if (!binding || binding.revision !== expected || (turn && (await savedSource(project)).revision !== expected)) throw Error('STALE');
          owner = binding.fetch;
          revision = expected;
        }
        if (!owner || revision !== source.revision || init.signal?.aborted || (await current())?.head !== project.head) throw Error('STALE');
        refused = false;
      } catch {
        refused = true;
        return Response.json({ error: 'SOURCE_UNAVAILABLE' }, { status: 409 });
      }
    }
    if (!owner || refused) return Response.json({ error: 'SESSION_EXPIRED' }, { status: 410 });
    return owner(url, init);
  };
  const dispose = refresh && disposals.get(refresh);
  if (dispose) disposals.set(transport, dispose);
  return transport;
}
export interface ProjectHosts {
  session(): RefreshQuestions;
  close(): Promise<void>;
}
/** Each conversation owns a private workspace. Only the existing UC-02 host may run a question. */
type Owner = Pick<LiveUc02Upstream, 'url' | 'close'> & { openOwner(): Promise<unknown> };
type OwnerOptions = Parameters<typeof createLiveUc02Upstream>[0];
export function liveProjectQuestions(options: Omit<OwnerOptions, 'repoRoot' | 'storeRoot'>, start: (options: OwnerOptions) => Promise<Owner> = createLiveUc02Upstream): ProjectHosts {
  const sessions = new Set<() => Promise<void>>();
  const retiring = new Set<Promise<void>>();
  let closed = false;
  return {
    session(): RefreshQuestions {
      let root: string | undefined;
      let owner: Owner | undefined;
      let revision: string | undefined;
      let retired = false;
      async function close() {
        sessions.delete(close);
        await owner?.close();
        if (root) await rm(root, { recursive: true, force: true });
        root = undefined;
        revision = undefined;
        owner = undefined;
      }
      const refresh: RefreshQuestions = async source => {
        if (closed || retired || (!root && sessions.size >= projectOwnerLimit)) return;
        try {
          if (!root) {
            sessions.add(close);
            root = await mkdtemp(join(tmpdir(), 'studio-question-'));
          }
          const repoRoot = join(root, 'source');
          if (revision !== source.revision) {
            revision = undefined;
            await rm(repoRoot, { recursive: true, force: true });
            for (const file of source.files) {
              const path = join(repoRoot, file.path);
              await mkdir(dirname(path), { recursive: true, mode: 0o700 });
              await writeFile(path, file.text, { flag: 'wx', mode: 0o600 });
            }
            revision = source.revision;
          }
          owner ??= await start({ ...options, disposableState: true, repoRoot, storeRoot: join(root, 'store') });
          await owner.openOwner();
          if (closed) throw Error('CLOSED');
          const origin = owner.url;
          const transport: typeof fetch = async (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set('origin', origin);
            return fetch(new URL(new URL(String(url)).pathname, origin), { ...init, headers });
          };
          return { revision, fetch: transport };
        } catch {
          await close();
          return;
        }
      };
      disposals.set(refresh, () => {
        if (retired) return;
        retired = true;
        const started = performance.now();
        const cleanup = close().finally(() => retiring.delete(cleanup));
        retiring.add(cleanup);
        void cleanup.catch(() => console.warn({ event: 'project.question.cleanup', outcome: 'failed', durationMs: performance.now() - started }));
      });
      return refresh;
    },
    async close() {
      closed = true;
      await Promise.all([...retiring, ...[...sessions].map(close => close())]);
    },
  };
}

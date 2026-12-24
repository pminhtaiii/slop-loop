import type { IncomingMessage } from 'node:http';
import { only } from './workspace-ui-repair-request.ts';

// Signed selection strings rotate on reconnect. Only a resolved target may supply a stable identity.
const projects = new WeakMap<IncomingMessage, string>();
export function bindIssueProject(req: IncomingMessage, target: object): void {
  projects.set(req, JSON.stringify(target));
}
export function issueProject(req: IncomingMessage): string {
  return projects.get(req) ?? JSON.stringify(req.headers['x-studio-selection'] ?? '');
}

type Stage = 'checking' | 'assessment' | 'admission' | 'execution';
type State = 'running' | 'pending' | 'paused';
/** A pause fences only the next dispatch on this in-memory operation. It cannot continue an approval. */
export function liveControl(
  id: string,
  url: string,
): {
  begin: (stage: 'assessment' | 'admission', signal: AbortSignal) => void;
  settle: (signal: AbortSignal) => Promise<void>;
  end: () => void;
  view: () => { id: string; url: string; revision: number; stage: Stage; state: State } | undefined;
  change: (body: Record<string, unknown>) => boolean;
} {
  let stage: Stage | undefined;
  let state: State = 'running';
  let revision = 0;
  let release: (() => void) | undefined;
  let ended = false;
  function end() {
    ended = true;
    release?.();
    release = undefined;
  }
  return {
    begin(next: Exclude<Stage, 'execution'>, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!stage) signal.addEventListener('abort', end, { once: true });
      stage = next;
      revision++;
    },
    async settle(signal: AbortSignal) {
      signal.throwIfAborted();
      if (state === 'pending') {
        state = 'paused';
        revision++;
        await new Promise<void>(resolve => {
          release = resolve;
        });
        signal.throwIfAborted();
      }
      if (ended) throw Error('Repair ended');
      stage = stage === 'assessment' ? 'checking' : 'execution';
      revision++;
    },
    end,
    view() {
      if (!stage || ended) return;
      return { id, url, revision, state, stage };
    },
    change(body: Record<string, unknown>) {
      if (!stage || ended || stage === 'execution' || stage === 'checking' || !only(body, ['id', 'revision', 'recovery']) || body['id'] !== id || body['revision'] !== revision) return false;
      if (body['recovery'] === 'pause' && state === 'running') state = 'pending';
      else if (body['recovery'] === 'resume' && state === 'paused' && release) {
        state = 'running';
        release();
        release = undefined;
      } else return false;
      revision++;
      return true;
    },
  };
}

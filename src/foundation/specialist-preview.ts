/** Adapter capability, scoped to the owner's single admitted request. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProviderRequest } from '../contracts/foundation/uc03.ts';

export const phrases = {
  investigator: ['I will inspect the failure.', 'I will trace the cause.'],
  coder: ['I will prepare the patch.', 'I will check the change.'],
  reviewer: ['I will review the patch.', 'I will check the requirements.'],
} as const;

export type PreviewRole = keyof typeof phrases;

interface Turn {
  readonly request: ProviderRequest;
  readonly publish: (text: string) => void;
  review?: unknown;
}
const turns = new AsyncLocalStorage<Turn>();

export function withSpecialistTurn<T>(request: ProviderRequest, publish: Turn['publish'], run: (turn: Turn) => Promise<T>): Promise<T> {
  let closed = false;
  const turn = {
    request,
    publish(text: string) {
      if (closed) return;
      closed = !text;
      publish(text);
    },
  };
  return turns.run(turn, () => run(turn));
}

export function eligibleTurn(request: ProviderRequest, enabled: boolean, reviewer: boolean): (Turn & { role: PreviewRole }) | undefined {
  const turn = turns.getStore();
  if (!enabled || !turn) return;
  const bound = turn.request;
  if (
    bound.runId !== request.runId ||
    bound.taskId !== request.taskId ||
    bound.providerRequestId !== request.providerRequestId ||
    bound.reservationRef !== request.reservationRef ||
    bound.purpose !== request.purpose ||
    bound.role !== request.role ||
    bound.modelId !== request.modelId
  )
    return;
  if (request.role === 'reviewer' && request.purpose === 'final-review' && reviewer) return Object.assign(turn, { role: 'reviewer' as const });
  if (request.role !== 'coder') return;
  if (request.purpose === 'propose-plan') return Object.assign(turn, { role: 'investigator' as const });
  if (request.purpose === 'propose-patch' || request.purpose === 'propose-repair') return Object.assign(turn, { role: 'coder' as const });
  return;
}

export function publicSnapshot(role: PreviewRole, text: string): boolean {
  return (
    text.length > 0 &&
    text.length <= 480 &&
    text.endsWith('.') &&
    text
      .slice(0, -1)
      .split('. ')
      .every(part => phrases[role].some(value => value === part + '.'))
  );
}

/** Every visible character must already belong to the role's fixed public vocabulary. */
export function publicPrefix(role: PreviewRole, text: string): boolean {
  if (!text || text.length > 480) return false;
  const parts = text.split('. ');
  const partial = parts.pop() ?? '';
  return parts.every(part => phrases[role].some(sentence => sentence === part + '.')) && phrases[role].some(sentence => sentence.startsWith(partial));
}

export function guidance(role: PreviewRole, live = false, wrapped = false): string {
  if (live) {
    const opening = '{"commentary":{"purpose":"intention","text":"' + phrases[role].join(' ') + '"},';
    return (
      ' Every reply, including inspect, must start with this exact JSON prefix: ' +
      opening +
      ' Copy the commentary text verbatim, exactly ' +
      phrases[role].join(' ').length +
      ' characters. Close its quote immediately after the second period. No additions, repetition, substitutions or task details in commentary. Then include ' +
      (wrapped ? 'the "proposal" field containing the selected object' : 'all fields of the selected object directly at the root, starting with "kind"') +
      ' and close the root object. No other fields.'
    );
  }
  return ' Optional exception: put "commentary" first, as {"purpose":"intention","text":"' + phrases[role].join(' ') + '"} using one or both sentences if applicable. No evidence claims.';
}

// Only an unambiguous initial path can open a preview. Decode complete escapes, including escaped periods.
const path = /^\s*\{\s*"commentary"\s*:\s*\{\s*"purpose"\s*:\s*"(?:intention|direction_change)"\s*,\s*"text"\s*:\s*"/u;
export function observePrefix(role: PreviewRole, publish: Turn['publish'], progressive = false): (content: string) => void {
  let last = '';
  let closed = false;
  let offset = 0;
  let decoded = '';
  function retract() {
    closed = true;
    if (last) publish('');
  }
  return content => {
    if (closed) return;
    if (!offset) {
      const match = path.exec(content.slice(0, 4096));
      if (!match) {
        if (content.length >= 4096) closed = true;
        return;
      }
      offset = match[0].length;
    }
    let candidate = last;
    while (offset < content.length) {
      const ch = content[offset];
      if (ch === '"') {
        closed = true;
        if (!progressive) return;
        if (!publicSnapshot(role, decoded)) return retract();
        break;
      }
      if (ch === '\\') {
        const token = content.slice(offset, offset + 6);
        if (token.length < 6 && /^\\(?:u[\da-fA-F]{0,3})?$/u.test(token)) break;
        if (!/^\\u[\da-fA-F]{4}$/u.test(token)) return retract();
        decoded += String.fromCharCode(parseInt(token.slice(2), 16));
        offset += 6;
      } else {
        decoded += ch;
        offset++;
      }
      if (decoded.length > 480) return retract();
      if (decoded.endsWith('.')) {
        if (!publicSnapshot(role, decoded)) return retract();
        candidate = decoded;
      }
    }
    if (progressive && decoded) {
      if (!publicPrefix(role, decoded)) return retract();
      candidate = decoded;
    }
    if (candidate !== last) {
      last = candidate;
      publish(last);
    }
  };
}

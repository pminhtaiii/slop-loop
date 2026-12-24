/** Bind one operator-approved, free-only replay window to Studio. Owners must settle all model IO through the supplied envelope. */
import { randomUUID } from 'node:crypto';
import { createPilotBudget, type PilotAuthorization, type PilotBudget } from './issue-pilot-budget.ts';
import { pilotModels, type GeminiOptions } from './issue-pilot-decision.ts';
import { createIssueJourney } from './issue-pilot-routing.ts';
import { createIssueReader } from './issue-pilot-import.ts';
import type { IssuePilotConfig } from './issue-pilot.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { createLiveUc02Upstream, type LiveUc02Upstream } from './workspace-ui-live-questions.ts';

type Owners = Pick<Parameters<typeof createIssueJourney>[0], 'repair' | 'investigation'>;
interface Options extends GeminiOptions {
  readonly authorization: PilotAuthorization;
  readonly approved: Readonly<Record<number, string>>;
  readonly source: IssuePilotConfig;
  readonly owners?: (budget: PilotBudget) => Owners;
}
export function createPilot(options: Options): { issues: IssuePilotConfig; budget: PilotBudget; fresh: () => IssuePilotConfig; close: () => Promise<void> } {
  const { authorization, source, apiKey, questionModel } = options;
  if (authorization.freeOnly !== true) throw Error('paid pilot disabled');
  const budget = createPilotBudget(authorization);
  const models = pilotModels(options, budget, authorization.maxCalls);
  const approved = new Map(Object.entries(options.approved));
  if (!approved.size || typeof source.mcp !== 'function' || new Set(approved.values()).size !== approved.size) throw Error('pilot registration');
  for (const [n, id] of approved) if (!/^[1-9]\d*$/u.test(n) || !Number.isSafeInteger(Number(n)) || typeof id !== 'string' || !/^[1-9]\d{0,19}$/u.test(id)) throw Error('pilot registration');
  createIssueReader(source);
  const closed = new AbortController();
  const mcp = source.mcp;
  const bound: IssuePilotConfig = {
    ...source,
    mcp: async (input, parent) => {
      const id = approved.get(String(input.issue_number));
      if (!id) throw Error('pilot issue');
      const record = await budget.bounded(AbortSignal.any([parent, closed.signal]), signal => mcp(input, signal));
      if (!isObj(record) || record['issueId'] !== id) throw Error('pilot issue');
      return record;
    },
  };
  let upstream: Promise<LiveUc02Upstream> | undefined;
  function fresh(): IssuePilotConfig {
    closed.signal.throwIfAborted();
    const owners = options.owners?.(budget);
    const journey = createIssueJourney({
      source: bound,
      provider: models.provider,
      ...(owners?.repair ? { repair: owners.repair } : {}),
      ...(owners?.investigation ? { investigation: owners.investigation } : {}),
      questions: async () => {
        const opening = (upstream ??= createLiveUc02Upstream({
          repoRoot: bound.source,
          storeRoot: bound.source,
          operatorToken: randomUUID(),
          env: { GEMINI_API_KEY: apiKey, GEMINI_MODEL_ID: questionModel },
          fetch: models.questions,
        }));
        const active = await opening.catch(() => {
          if (upstream === opening) upstream = undefined;
          return undefined;
        });
        if (!active) throw Error('Question owner unavailable');
        return active.openOwner();
      },
    });
    const issues: IssuePilotConfig = {
      ...bound,
      continueIssue: (report, action, parent, registerCancel, observer) =>
        budget
          .bounded(AbortSignal.any([closed.signal, parent]), signal => journey(report, action, signal, registerCancel, observer))
          .catch(() => ({ message: 'Pilot interrupted. Check budget and owner state.' })),
    };
    return issues;
  }
  return {
    issues: fresh(),
    fresh,
    budget,
    close: async () => {
      closed.abort();
      await (await upstream)?.close();
    },
  };
}

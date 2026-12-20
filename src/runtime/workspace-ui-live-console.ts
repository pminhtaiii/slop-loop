/** Live UC-01/UC-06 auxiliary routes. Repair and consent require an admitted host. */
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TriageTarget } from './workspace-ui-target.ts';
import { createConsoleServer } from './console-server.ts';
import { fail } from './evaluation-service.ts';
import { createUc01HttpService } from './uc01-http.ts';
import { resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';
import { createLiveUc06Port } from './workspace-ui-live-triage-review.ts';

// Reopening an existing namespace must never follow a redirected session or accounting path.
function verifyStorageTree(root: string): void {
  const pending = [root];
  for (const directory of pending) {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const entry = lstatSync(path);
      if (entry.isDirectory() && !entry.isSymbolicLink()) pending.push(path);
      else if (!entry.isFile() || entry.nlink !== 1) throw new Error('Invalid UC-01 storage namespace');
    }
  }
}

export interface LiveConsoleUpstream {
  readonly url: string;
  readonly close: () => Promise<void>;
}

export async function createLiveConsoleUpstream(options: {
  readonly target?: TriageTarget | undefined;
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly operatorToken: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<LiveConsoleUpstream> {
  const env = options.env ?? process.env;
  let storeRoot = options.storeRoot;
  if (options.target && options.target.id !== 'workspace') {
    for (const part of ['uc01-targets', options.target.id]) {
      storeRoot = join(storeRoot, part);
      const existing = lstatSync(storeRoot, { throwIfNoEntry: false });
      if (existing && part === options.target.id && existing.isDirectory() && !existing.isSymbolicLink()) verifyStorageTree(storeRoot);
      if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('Invalid UC-01 storage namespace');
    }
  }
  const uc01 = createUc01HttpService({
    repositoryId: options.target?.id ?? 'workspace',
    gemini: resolveLiveGeminiConfig({ ...env, GEMINI_MODEL_ID: env['GEMINI_MODEL_ID']?.trim() || env['GEMINI_MODEL'] }),
    responseLanguage: 'en',
    repoRoot: options.target?.root ?? options.repoRoot,
    storeRoot,
    env,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const uc06 = createLiveUc06Port({
    repoRoot: options.repoRoot,
    env,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  const server = createConsoleServer({
    service: {
      startExperiment: async () => fail('blocked', 'REAL_REPAIR_HOST_REQUIRED'),
      getExperiment: () => fail('blocked', 'REAL_REPAIR_HOST_REQUIRED'),
      answerClarification: async () => fail('blocked', 'REAL_REPAIR_HOST_REQUIRED'),
      issueDirection: async () => fail('blocked', 'REAL_REPAIR_HOST_REQUIRED'),
      continueExperiment: async () => fail('blocked', 'REAL_REPAIR_HOST_REQUIRED'),
    },
    catalog: [],
    operatorToken: options.operatorToken,
    uc01,
    uc06,
  });

  const address = await server.listen();
  return {
    url: `http://${address.host}:${address.port}`,
    close: () => server.close(),
  };
}

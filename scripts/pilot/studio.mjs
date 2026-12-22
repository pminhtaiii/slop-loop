/** Local operator entry point for one free-only Studio pilot window. */
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startWorkspaceUiServer } from '../../src/cli/workspace-ui.ts';
import { matchesStore } from '../../src/runtime/issue-pilot-checkout.ts';
import { createIssueReader } from '../../src/runtime/issue-pilot-import.ts';
import { createPilot } from '../../src/runtime/issue-pilot-live.ts';
import { createLiveInvestigation } from '../../src/runtime/issue-pilot-live-investigation.ts';
import { createLiveRepair } from '../../src/runtime/issue-pilot-live-repair.ts';
import { supportsGroqTriage } from '../../src/triage/triage-groq.ts';

function outside(root, path) {
  const child = relative(root, path);
  return isAbsolute(child) || child === '..' || child.startsWith('..' + sep);
}

function bindPilot(config) {
  const { source, storeRoot, repairRegistration: repair, approved, authorizedStart: grant, apiKey, permitsText, investigationModel = config.questionModel } = config;
  if (typeof config.token !== 'string' || config.token.trim().length < 16) throw Error('Missing operator token');
  if (!matchesStore(source.source, source.revision) || !isAbsolute(storeRoot) || !outside(source.source, storeRoot)) throw Error('Invalid store registration');
  if (
    !isAbsolute(repair.hostPath) ||
    !statSync(repair.hostPath, { throwIfNoEntry: false })?.isFile() ||
    !isAbsolute(repair.repositoryRoot) ||
    repair.checkSetId !== 'checks-configured' ||
    !repair.env.GROQ_API_KEY?.trim()
  )
    throw Error('Missing repair host');
  if ('preauthorized' in repair || (grant !== undefined && (!grant || !Object.values(approved).includes(grant.issueId) || grant.reportDigest !== repair.reportDigest)))
    throw Error('Invalid repair start grant');

  const { repositoryId, revision, commit } = source;
  const pilot = createPilot({
    source,
    approved,
    authorization: config.authorization,
    apiKey,
    questionModel: config.questionModel,
    permitsText,
    owners(budget) {
      const { investigation, assess } = createLiveInvestigation({
        source: source.source,
        repositoryId,
        revision,
        commit,
        storeRoot,
        budget,
        permitsText,
        model: investigationModel,
        apiKey: supportsGroqTriage(investigationModel) ? repair.env.GROQ_API_KEY : apiKey,
      });
      const lane = createLiveRepair({
        ...repair,
        source: source.source,
        repositoryId,
        revision,
        commit,
        budget,
        assess,
        ...(grant
          ? {
              preauthorized: {
                issueId: grant.issueId,
                read: (url, signal) => createIssueReader(pilot.issues)(url, signal),
              },
            }
          : {}),
      });
      return { investigation, repair: lane };
    },
  });
  return pilot;
}

/** Start on a random loopback port. No reads or model calls until a user submits a link.
 * Close aborts outstanding work and releases the operator's optional transport once.
 */
export async function startPilotStudio(config) {
  const pilot = bindPilot(config);
  let studio;
  let closing;
  const close = () => (closing ??= Promise.all([pilot.close(), studio?.close(), config.close?.()]).then(() => undefined));
  try {
    studio = await startWorkspaceUiServer({ port: 0, standalone: true, token: config.token, studio: { issues: pilot.issues } });
    pilot.budget.signal.throwIfAborted();
    return { url: studio.url, budget: pilot.budget, close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function main([path, ...extra]) {
  const root = realpathSync.native(fileURLToPath(new URL('../../', import.meta.url)));
  if (!path || extra.length || !isAbsolute(path) || !outside(root, realpathSync.native(path))) throw Error('External registration required');
  const registration = await import(pathToFileURL(path).href);
  const studio = await startPilotStudio(registration.default);
  const stop = () => {
    setTimeout(() => process.exit(1), 10000).unref();
    void studio.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  studio.budget.signal.addEventListener('abort', stop, { once: true });
  console.log(studio.url + '/conversation/issues');
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Pilot startup failed. Check the external registration, host, grants and limits.');
    process.exit(1);
  });
}

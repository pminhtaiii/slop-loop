/** Bind the sole absent-to-Git transition to the original profile and the exclusively created directory. */
import { lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { absentHead, inspectCheckout, readRegular, type Checkout } from './project-source.ts';
import { initializeEmpty, setupPrefix } from './project-init.ts';
import { digest, directoryId, ensure } from './task-state.ts';
import { publishRecord } from './task-durable.ts';
import type { Project, ProjectOptions } from './project-library.ts';
import { stableInput } from './project-capture.ts';
import { withProfileLock } from './project-profile-lock.ts';

type Selected = Pick<Project, 'id' | 'root' | 'identity'>;
function files(directory: string, id: string) {
  const intent = 'init-' + id;
  return { intent, claim: intent + '.claimed', complete: intent + '.complete', path: join(directory, intent) };
}
function receipt(plan: string, profile: Selected, identity: string) {
  return digest([plan, profile.id, profile.root, profile.identity, identity]);
}
function identityOf(profile: Selected, id: string) {
  return profile.identity.slice(0, -'absent'.length) + id;
}

/** Only an explicit task start can see a claimed, unfinished repository as a pre-Git snapshot. */
export async function retryCheckout(directory: string, profile: Selected): Promise<Checkout> {
  const { intent, claim, complete } = files(directory, profile.id);
  if (profile.identity.endsWith(':absent') && !lstatSync(join(directory, complete), { throwIfNoEntry: false })) {
    const proof = await readRegular(directory, claim, 2048);
    const plan = proof && (await readRegular(directory, intent, 2048))?.toString();
    if (plan?.startsWith('v2:')) {
      const admin = join(profile.root, '.git');
      const id = await directoryId(admin, true);
      ensure(proof?.toString() === receipt(plan, profile, identityOf(profile, id)));
      await setupPrefix(admin);
      return inspectCheckout(profile.root, false, id);
    }
  }
  return inspectCheckout(profile.root);
}

/** Stale picker handles may cross only the recorded transition, never an external git init or replacement. */
export async function matchesCheckout(directory: string, profile: Selected, checkout: Checkout): Promise<boolean> {
  if (!profile.identity.endsWith(':absent')) return profile.identity === checkout.identity;
  const { intent, claim, complete } = files(directory, profile.id);
  if (checkout.head === absentHead) return profile.identity === checkout.identity && (!!checkout.initializing || !lstatSync(join(directory, claim), { throwIfNoEntry: false }));
  const plan = (await readRegular(directory, intent, 2048))?.toString();
  if (!plan) return false;
  const expected = receipt(plan, profile, checkout.identity);
  return (await readRegular(directory, claim, 2048))?.toString() === expected && (!plan.startsWith('v2:') || (await readRegular(directory, complete, 2048))?.toString() === expected);
}

export async function initializeProject(project: Project, options: ProjectOptions, current: () => Promise<Project | undefined>, operation: string): Promise<Project> {
  ensure(options.taskSetup !== false && project.head === absentHead);
  const { directory } = options;
  const { path, intent, claim, complete } = files(directory, project.id);
  return withProfileLock(path, async () => {
    const selected = await current();
    ensure(selected && selected.identity === project.identity && selected.initializing === project.initializing);
    const input = await stableInput(project, current, options);
    ensure(input && input.head === absentHead && Object.entries(input.untracked).some(([path, text]) => path.endsWith('.py') && text.trim()));
    // A reopened browser can supply a new request ID. Keep the original caller and saved input bound.
    const key: unknown = JSON.parse(operation);
    ensure(Array.isArray(key) && typeof key[0] === 'string');
    const plan = 'v2:' + digest([project.id, project.root, project.identity, key[0], input]);
    const prior = await readRegular(directory, intent, 2048);
    if (prior) ensure(prior.toString() === plan);
    else await publishRecord(directory, intent, plan);
    const checked = await retryCheckout(directory, project);
    ensure(checked.identity === project.identity && checked.initializing === project.initializing);
    if (!project.initializing) await mkdir(project.admin, { mode: 0o700 });
    const id = await directoryId(project.admin, true);
    const identity = identityOf(project, id);
    const proof = receipt(plan, project, identity);
    if (!project.initializing) await publishRecord(directory, claim, proof);
    else ensure((await readRegular(directory, claim, 2048))?.toString() === proof);
    const prefix = await setupPrefix(project.admin);
    ensure((project.initializing || !prefix) && (await directoryId(project.admin, true)) === id);
    await initializeEmpty(project.admin, prefix);
    await setupPrefix(project.admin);
    ensure((await directoryId(project.admin, true)) === id && (await inspectCheckout(project.root)).identity === identity);
    await publishRecord(directory, complete, proof);
    const result = await current();
    ensure(result && result.identity === identity);
    return result;
  });
}

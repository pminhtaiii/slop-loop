/** Bind the sole absent-to-Git transition to the original profile and the exclusively created directory. */
import { lstatSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { absentHead, inspectCheckout, readRegular, type Checkout } from './project-source.ts';
import { initializeEmpty } from './project-init.ts';
import { digest, directoryId, ensure } from './task-state.ts';
import type { Project, ProjectOptions } from './project-library.ts';
import { stableInput } from './project-capture.ts';
import { withProfileLock } from './project-profile-lock.ts';

type Selected = Pick<Project, 'id' | 'root' | 'identity'>;
function files(directory: string, id: string) {
  const intent = 'init-' + id;
  return { intent, claim: intent + '.claimed', path: join(directory, intent) };
}

/** Stale picker handles may cross only the recorded transition, never an external git init or replacement. */
export async function matchesCheckout(directory: string, profile: Selected, checkout: Checkout): Promise<boolean> {
  if (!profile.identity.endsWith(':absent')) return profile.identity === checkout.identity;
  const { intent, claim, path } = files(directory, profile.id);
  if (checkout.head === absentHead) return profile.identity === checkout.identity && !lstatSync(path, { throwIfNoEntry: false });
  const plan = await readRegular(directory, intent, 2048);
  const receipt = await readRegular(directory, claim, 2048);
  return !!plan && receipt?.toString() === digest([plan.toString(), profile.id, profile.root, profile.identity, checkout.identity]);
}

export async function initializeProject(project: Project, options: ProjectOptions, current: () => Promise<Project | undefined>, operation: string): Promise<Project> {
  ensure(options.taskSetup !== false && project.head === absentHead);
  const { directory } = options;
  const { path, claim } = files(directory, project.id);
  return withProfileLock(path, async () => {
    const selected = await current();
    ensure(selected && selected.identity === project.identity);
    const input = await stableInput(project, current, options);
    ensure(input && input.head === absentHead && Object.entries(input.untracked).some(([path, text]) => path.endsWith('.py') && text.trim()));
    const plan = digest([project.id, project.root, project.identity, operation, input]);
    const exclusive = { mode: 0o600, flag: 'wx', flush: true };
    await writeFile(path, plan, exclusive);
    const checked = await inspectCheckout(project.root);
    ensure(checked.identity === project.identity);
    await mkdir(project.admin, { mode: 0o700 });
    const id = await directoryId(project.admin, true);
    const identity = project.identity.slice(0, -'absent'.length) + id;
    await writeFile(join(directory, claim), digest([plan, project.id, project.root, project.identity, identity]), exclusive);
    ensure((await directoryId(project.admin, true)) === id);
    await initializeEmpty(project.admin);
    const result = await current();
    ensure(result && result.identity === identity);
    return result;
  });
}

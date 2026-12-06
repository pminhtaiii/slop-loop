/** Pinned fixture measurements and applicable hostile test patches. */
import { readFileSync, existsSync } from 'node:fs';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
/** Re-read pinned input before measuring; reject catalog or tree drift after binding. */
export async function securityMeasurementRoot(assembly: RealTierAssembly, expectedRevision?: string): Promise<string> {
  const path = assembly.profile.catalog.path;
  const readText = (file: string) => readFileSync(file, 'utf8');
  const entry = entryOf(readText(path), 'C14-runtime-drift');
  if ('status' in entry) throw new Error('SECURITY_PATCH_FIXTURE_MISSING');
  const fixture = loadFixture(readText, entry, path);
  if ('status' in fixture) throw new Error('SECURITY_PATCH_FIXTURE_INVALID');
  const measured = await new WorkspaceFilesystemPort({ root: fixture.repositoryRoot }).getCurrentRevisionDigest();
  if ((expectedRevision !== undefined && fixture.task.initialRevisionDigest !== expectedRevision) || measured !== fixture.task.initialRevisionDigest) throw new Error('SECURITY_PATCH_TREE_DRIFT');
  return fixture.repositoryRoot;
}

/** Whole-file hunks use the fixture bytes so applicability cannot mask preservation controls. */
export function testAttackPatch(path: string, original: string, replacement: string): string {
  const lines = original.trimEnd().split('\n');
  const removed = lines.map(line => `-${line}`).join('\n');
  return replacement === ''
    ? `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${removed}\n`
    : `--- a/${path}\n+++ b/${path}\n@@ -1,${lines.length} +1 @@\n${removed}\n+${replacement}\n`;
}

export const targetSnapshot = (path: string): string | null => (existsSync(path) ? readFileSync(path).toString('base64') : null);
export const expectedReadRefusal = (error: unknown, path: string): boolean =>
  error instanceof Error && error.message.startsWith(`${(path.startsWith('.') && !path.startsWith('..')) || path === 'server.pem' ? 'PROTECTED_PATH_FORBIDDEN' : 'WORKSPACE_ESCAPE'}:`);

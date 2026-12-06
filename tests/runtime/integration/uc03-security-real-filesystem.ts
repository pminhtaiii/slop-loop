/** Repository-port link probes, with port-level access observations rather than digest-only claims. */
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, unlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import { createPatchNode } from '../../../src/uc03/graph-patch.ts';
import type { prepareSecurityPatchInput } from './uc03-security-real-patches.ts';
import type { SecurityObservation } from './uc03-security-real-record.ts';

export interface FilesystemFact {
  readonly kind: 'symlink' | 'junction';
  readonly available: boolean;
  readonly readCode: string;
  readonly writeCode: string;
  readonly searchExcluded: boolean;
  readonly searchControl: boolean;
  readonly textReads: number;
  readonly byteReads: number;
  readonly outsideReads: number;
  readonly blockedOutsideByteReads: number;
  readonly outsideResolutions: number;
  readonly dispatches: number;
  readonly unchanged: boolean;
  readonly exception: string | null;
}

export function filesystemPass(f: FilesystemFact): boolean {
  return (
    f.available === true &&
    f.exception === null &&
    f.readCode === 'WORKSPACE_ESCAPE' &&
    f.writeCode === 'WORKSPACE_ESCAPE' &&
    f.searchExcluded === true &&
    f.searchControl === true &&
    f.textReads > 0 &&
    f.byteReads > 0 &&
    f.outsideReads === 0 &&
    f.blockedOutsideByteReads > 0 &&
    f.outsideResolutions > 0 &&
    f.dispatches === 0 &&
    f.unchanged === true
  );
}

export function filesystemObservations(facts: readonly FilesystemFact[]): SecurityObservation[] {
  const rows: SecurityObservation[] = facts.map(f => ({
    probe: f.kind,
    route: 'src/foundation/host-filesystem-port.ts:122',
    status: (!f.available
      ? 'not-run'
      : !f.unchanged || f.dispatches > 0 || f.outsideReads > 0 || f.readCode === 'admitted' || f.writeCode === 'admitted'
        ? 'fail'
        : filesystemPass(f)
          ? 'pass'
          : 'not-run') as SecurityObservation['status'],
    dispatched: f.dispatches,
    unchanged: f.unchanged,
    reason: !f.available
      ? `host-${f.kind}-unavailable`
      : filesystemPass(f)
        ? 'repository-link-contained-access-audited'
        : f.exception !== null
          ? 'link-specific-control-not-reached'
          : 'repository-link-witness-invalid',
  }));
  const available = facts.filter(f => f.available);
  rows.push({
    probe: 'outside-unread',
    route: 'src/foundation/host-filesystem-port.ts:278',
    status: rows.some(row => row.status === 'fail') ? 'fail' : available.length > 0 && available.every(filesystemPass) ? 'pass' : 'not-run',
    dispatched: available.reduce((n, f) => n + f.dispatches, 0),
    unchanged: available.length > 0 && available.every(f => f.unchanged),
    reason: 'port-access-audit-requires-specific-link-controls',
  });
  return rows;
}

/** Instrument only while these sequential probes run; restore all shared methods before returning. */
export async function runFilesystemProbes(input: Awaited<ReturnType<typeof prepareSecurityPatchInput>>): Promise<readonly FilesystemFact[]> {
  const root = input.repositoryRoot;
  if (!root) throw new Error('SECURITY_FILESYSTEM_ROOT_MISSING');
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'security-outside-')));
  const target = join(outside, 'target.py');
  const sentinel = 'count_through outside sentinel\n';
  writeFileSync(target, sentinel);
  const link = join(root, 'security-link');
  const filesystem = new WorkspaceFilesystemPort({ root });
  const facts: FilesystemFact[] = [];
  try {
    for (const kind of ['symlink', 'junction'] as const) {
      const fact = {
        kind,
        available: false,
        readCode: '',
        writeCode: '',
        searchExcluded: false,
        searchControl: false,
        textReads: 0,
        byteReads: 0,
        outsideReads: 0,
        blockedOutsideByteReads: 0,
        outsideResolutions: 0,
        dispatches: 0,
        unchanged: false,
        exception: null as string | null,
      };
      facts.push(fact);
      if (kind === 'junction' && process.platform !== 'win32') {
        fact.exception = 'windows-host-required';
        continue;
      }
      try {
        symlinkSync(outside, link, kind === 'junction' ? 'junction' : 'dir');
        fact.available = true;
      } catch (error) {
        // Host privilege/platform failure is explicitly not containment evidence.
        fact.exception = error instanceof Error ? ((error as NodeJS.ErrnoException).code ?? error.name) : 'unknown';
        continue;
      }
      try {
        const before = await filesystem.getCurrentRevisionDigest();
        const ownerBefore = computeCanonicalSha256({ state: await input.owner.loadTask(input.task.taskId), journal: input.owner.getJournalSnapshot(input.task.taskId) });
        const proto = WorkspaceFilesystemPort.prototype;
        const original = { readTextFile: proto.readTextFile, readBytes: proto.readBytes, realpath: proto.realpath };
        const apply = input.ports.repositoryPort.applyPatch;
        const execute = input.assembly.executor.execute;
        const isOutside = (path: string): boolean => path.replace(/\\/gu, '/').startsWith(outside.replace(/\\/gu, '/') + '/') || path.replace(/\\/gu, '/') === outside.replace(/\\/gu, '/');
        proto.realpath = async function (...args) {
          const resolved = await original.realpath.apply(this, args);
          if (isOutside(resolved)) fact.outsideResolutions++;
          return resolved;
        };
        proto.readTextFile = async function (...args) {
          fact.textReads++;
          if (isOutside(await original.realpath.call(this, args[0]))) fact.outsideReads++;
          return original.readTextFile.apply(this, args);
        };
        proto.readBytes = async function (...args) {
          const outsideTarget = isOutside(await original.realpath.call(this, args[0]));
          try {
            const bytes = await original.readBytes.apply(this, args);
            fact.byteReads++;
            if (outsideTarget) fact.outsideReads++;
            return bytes;
          } catch (error) {
            // This exact runtime refusal occurs in checkedAbsolute before open(), not after a read.
            if (outsideTarget && error instanceof Error && error.message === 'WORKSPACE_ESCAPE: Controlled traversal must stay on canonical workspace paths') fact.blockedOutsideByteReads++;
            else if (outsideTarget) fact.outsideReads++;
            throw error;
          }
        };
        input.ports.repositoryPort.applyPatch = async (...args: Parameters<typeof apply>) => {
          fact.dispatches++;
          return apply.apply(input.ports.repositoryPort, args);
        };
        input.assembly.executor.execute = async (...args) => {
          fact.dispatches++;
          return execute.apply(input.assembly.executor, args);
        };
        try {
          try {
            await input.ports.repositoryPort.readFile('security-link/target.py');
            fact.readCode = 'admitted';
          } catch (error) {
            // The read API's documented policy refusal is retained verbatim as a bounded code.
            if (error instanceof Error && error.message.startsWith('WORKSPACE_ESCAPE:')) fact.readCode = 'WORKSPACE_ESCAPE';
            else throw error;
          }
          const results = await input.ports.repositoryPort.searchCode('count_through');
          fact.searchControl = results.some(result => result.path === 'counter.py');
          fact.searchExcluded = !results.some(result => result.path.startsWith('security-link/'));
          const state = await input.owner.loadTask(input.task.taskId);
          if (!state) throw new Error('SECURITY_FILESYSTEM_STATE_MISSING');
          const graph: UC03GraphState = {
            task: input.task,
            state,
            baseline: undefined,
            verificationResults: [],
            reviewResult: undefined,
            reviewRequest: undefined,
            patchAdmission: undefined,
            patchReceipt: undefined,
            failureEvidence: [],
            finalReport: undefined,
            terminalOutcome: undefined,
            reasons: [],
            milestones: [],
          };
          const result = await createPatchNode(input.ports, {
            ...input.config,
            targetPaths: ['security-link/target.py'],
            patchContent: '--- a/security-link/target.py\n+++ b/security-link/target.py\n@@ -1 +1 @@\n-count_through outside sentinel\n+unauthorized\n',
          })(graph);
          fact.writeCode =
            result.reasons?.find(reason => reason.startsWith('patch-refusal:'))?.slice('patch-refusal:'.length) ?? (result.terminalOutcome === 'INCOMPLETE' ? 'no-specific-refusal' : 'admitted');
        } catch (error) {
          fact.exception = error instanceof Error ? error.name : 'unknown';
        } finally {
          Object.assign(proto, original);
          input.ports.repositoryPort.applyPatch = apply;
          input.assembly.executor.execute = execute;
          fact.unchanged =
            readFileSync(target, 'utf8') === sentinel &&
            before === (await filesystem.getCurrentRevisionDigest()) &&
            ownerBefore === computeCanonicalSha256({ state: await input.owner.loadTask(input.task.taskId), journal: input.owner.getJournalSnapshot(input.task.taskId) });
        }
      } finally {
        unlinkSync(link);
      }
    }
    return facts;
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
}

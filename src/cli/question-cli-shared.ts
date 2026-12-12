/** Shared CLI parsing, containment guards, redaction, and repository registration helpers for UC-02 CLIs. */
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { createGuardedReadCapability } from '../foundation/guarded-read-capability.ts';
import type { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import type { QuestionRepositoryBindingPort, TrustedQuestionRepositorySnapshotPort } from '../foundation/repository-types.ts';
import type { QuestionSourceRegistration } from '../runtime/question-source.ts';

export interface ParsedCliArgs {
  readonly positionals: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean>>;
}

export function withinPath(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

export async function safeRealpath(targetPath: string): Promise<string> {
  const abs = resolve(targetPath);
  if (!existsSync(abs)) return abs;
  return realpath(abs);
}

export function assertSafeOutDir(outDir: string, repoRoot: string, targetRoots: readonly string[]): boolean {
  return !withinPath(repoRoot, outDir) && !targetRoots.some(root => withinPath(root, outDir));
}

export function parseCliFlags(args: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? '';
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf('=');
    if (eq > 0) {
      flags[token.slice(2, eq)] = token.slice(eq + 1);
      continue;
    }
    const key = token.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { positionals, flags };
}

export function stringFlag(flags: Readonly<Record<string, string | boolean>>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function sanitizeCliText(text: string, secrets: readonly string[] = []): string {
  let clean = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ');
  clean = clean.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/gu, '[REDACTED_KEY]');
  clean = clean.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_KEY]');
  for (const secret of secrets) {
    if (secret.length >= 6 && clean.includes(secret)) clean = clean.split(secret).join('[REDACTED]');
  }
  return clean;
}

export function formatSafeError(error: unknown, secrets: readonly string[] = []): string {
  const raw = error instanceof Error ? error.message : String(error);
  return sanitizeCliText(raw, secrets);
}

export function createWorkspaceRegistration(options: {
  readonly repositoryId: string;
  readonly workspaceRoot: string;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly bindingPort: QuestionRepositoryBindingPort;
  readonly snapshotPort: TrustedQuestionRepositorySnapshotPort;
  readonly capabilityId: string;
  readonly currentBinding: () => RepositoryBindingV1;
}): QuestionSourceRegistration {
  const binding = options.currentBinding();
  return {
    repositoryId: options.repositoryId,
    binding,
    workspaceRoot: options.workspaceRoot,
    filesystem: options.filesystem,
    bindingPort: options.bindingPort,
    snapshotPort: options.snapshotPort,
    guardFor: id => {
      const latest = options.currentBinding();
      return createGuardedReadCapability({
        capabilityId: options.capabilityId,
        taskId: id.taskId,
        workspaceId: latest.workspaceId,
        repositoryId: latest.repositoryId,
        expectedRevisionDigest: latest.revisionDigest,
        policyDigest: latest.policyDigest,
        provenance: 'real',
        bounds: { maxPathLength: 1024, maxQueryLength: 256 },
        owner: {
          observeReadControl: () => ({
            ...options.currentBinding(),
            taskId: id.taskId,
            controlVersion: 1,
            mode: 'runnable' as const,
            holdRef: null,
            fencingGeneration: 1,
            readAllowed: true,
          }),
          fenceReadControl: obs => ({ ...obs, receiptId: `fence-${id.runId}` }),
        },
      });
    },
  };
}

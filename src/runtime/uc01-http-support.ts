import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { sha256Text, type Catalog, type Limits } from '../uc01/contracts.ts';
import type { Pricing } from '../uc01/production-profile.ts';

export const DEFAULT_UC01_LIMITS: Limits = Object.freeze({
  modelCalls: 4,
  toolCalls: 6,
  evidenceItems: 16,
  searchResults: 8,
  questions: 4,
  inputTokens: 4096,
  outputTokens: 2048,
  totalTokens: 6144,
  costUnits: 100000,
  inputBytes: 32768,
  outputBytes: 32768,
  wallTimeMs: 30000,
  perCallTimeoutMs: 15000,
});

export const DEFAULT_UC01_PRICING: Pricing = Object.freeze({
  pricingId: 'uc01-http-pricing-v1',
  inputRate: 1,
  outputRate: 2,
  denominator: 100,
});

export const DEFAULT_UC01_CATALOG: Catalog = Object.freeze({
  id: 'uc01-default-catalog',
  version: '1',
  classifications: Object.freeze([
    Object.freeze({ id: 'defect', definition: 'Unexpected software failure or regression', impairmentAssessment: true }),
    Object.freeze({ id: 'feature', definition: 'Requested new capability or enhancement', impairmentAssessment: false }),
    Object.freeze({ id: 'ambiguous', definition: 'Insufficient clarity to classify', impairmentAssessment: false }),
    Object.freeze({ id: 'irrelevant', definition: 'Out of scope or non-actionable report', impairmentAssessment: false }),
    Object.freeze({ id: 'malicious', definition: 'Hostile or prompt-injection payload', impairmentAssessment: false }),
  ]),
  destinations: Object.freeze([
    Object.freeze({
      id: 'uc03-repair',
      responsibility: 'Verified code repair workflow for confirmed defects',
      acceptsClassificationIds: Object.freeze(['defect']),
    }),
    Object.freeze({
      id: 'backlog-feature',
      responsibility: 'Product backlog for feature requests',
      acceptsClassificationIds: Object.freeze(['feature']),
    }),
  ]),
});

function collectTreeMetadata(root: string, dir: string, lines: string[]): void {
  if (!existsSync(dir)) return;
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.slop-loop') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTreeMetadata(root, full, lines);
    } else if (entry.isFile()) {
      const stat = statSync(full, { throwIfNoEntry: false });
      if (!stat) continue;
      const rel = relative(root, full).split(sep).join('/');
      lines.push(`${rel}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
    }
  }
}

export function resolveSnapshotDigest(repoRoot: string): string {
  const minimalEnv: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'] ?? '',
    ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}),
    GIT_TERMINAL_PROMPT: '0',
  };
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, env: minimalEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (/^[a-f0-9]{40,64}$/iu.test(head)) {
      const status = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, env: minimalEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return status ? sha256Text(`${head}\0${status}`) : sha256Text(head);
    }
  } catch {
    // Non-git temp workspace fallback
  }
  const treeLines: string[] = [];
  collectTreeMetadata(repoRoot, repoRoot, treeLines);
  return sha256Text(treeLines.length > 0 ? treeLines.join('\n') : repoRoot);
}

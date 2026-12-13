/**
 * Live Gemini-backed UC-01 (Issue Triage) and UC-06 (Code Review) ports for `workspace-ui --live`.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AssessmentPorts, ModelRequest } from '../uc01/assessment-ports.ts';
import type { Usage } from '../uc01/contracts.ts';
import type { ConsoleUc01Port } from './console-server.ts';
import { createUc01HttpService } from './uc01-http.ts';
import type { ConsoleUc06Port } from './uc06-http.ts';
import { buildTrackedWorkspaceMirror, callGeminiJson, resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';

const MAX_REVIEW_DIFF_BYTES = 48 * 1024;
const SAFE_GIT_RANGE = /^[A-Za-z0-9._/~^-]{1,128}(?:\.\.\.?[A-Za-z0-9._/~^-]{1,128})?$/u;

function buildUc01TriagePrompt(request: ModelRequest): string {
  const classes = request.catalog.classifications.map(c => c.id).join('|');
  const dests = request.catalog.destinations.map(d => `${d.id}(${d.acceptsClassificationIds.join(',')})`).join('|');
  const evIds = request.evidence.map(e => e.evidence.id).join(',');
  return [
    `UC-01 triage. Return ONLY JSON: {"kind":"assessment","proposal":{"classification":{"value":"${classes}","assertionIds":["a1"]},"severity":{"value":"P0|P1|P2|P3","functionality":{"summary":"...","known":true,"evidenceIds":["${evIds}"]},"affectedUsers":{"summary":"...","known":true,"evidenceIds":["${evIds}"]},"workaround":{"summary":"...","known":true,"evidenceIds":["${evIds}"]},"assertionIds":["a1"]},"destination":{"value":"<dest>","assertionIds":["a2"]},"assertions":[{"id":"a1","text":"...","basis":"fact","evidenceIds":["${evIds}"]},{"id":"a2","text":"...","basis":"inference","evidenceIds":["${evIds}"]}],"uncertainties":[],"evidenceIds":["${evIds}"],"questions":[]}}`,
    `Destinations: ${dests}`,
    `Issue: ${request.invocation.issue.title} — ${request.invocation.issue.originalReport.slice(0, 600)}`,
  ].join('\n');
}

function createGeminiUc01ModelAdapter(options: { readonly env?: Readonly<Record<string, string | undefined>>; readonly fetch?: typeof globalThis.fetch }): Pick<AssessmentPorts, 'proposeAssessment'> {
  return {
    async proposeAssessment(_context, _admission, request) {
      const gemini = resolveLiveGeminiConfig(options.env);
      if (!gemini) {
        return { kind: 'failure', status: 'uncertain', reasonCode: 'GEMINI_API_KEY_MISSING', eventRef: 'uc01-model' };
      }
      const res = await callGeminiJson<Record<string, unknown>>({
        config: gemini,
        prompt: buildUc01TriagePrompt(request),
        maxOutputTokens: 220,
        thinkingBudget: 0,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      if (!res.ok) {
        return { kind: 'failure', status: 'uncertain', reasonCode: res.reasonCode, eventRef: 'uc01-model' };
      }
      if (res.usage.inputTokens > 500 || res.usage.outputTokens > 250) {
        return { kind: 'failure', status: 'uncertain', reasonCode: 'provider-budget-exceeded', eventRef: 'uc01-model' };
      }
      const inputTokens = Math.max(0, Math.trunc(res.usage.inputTokens));
      const outputTokens = Math.max(0, Math.trunc(res.usage.outputTokens));
      const totalTokens = inputTokens + outputTokens;
      const usage: Usage = {
        inputTokens,
        outputTokens,
        totalTokens,
        costUnits: totalTokens,
        state: 'settled',
        reservationRef: request.reservationRef,
      };
      return { ...res.data, usage };
    },
  };
}

export function createLiveUc01Port(options: {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
}): ConsoleUc01Port {
  const uc01Store = join(options.storeRoot, 'uc01-live');
  mkdirSync(uc01Store, { recursive: true });
  const buildPort = (root: string): ConsoleUc01Port =>
    createUc01HttpService({
      repoRoot: root,
      storeRoot: uc01Store,
      repositoryId: 'workspace',
      policyOptions: { allow: () => ({ ok: true }) },
      modelAdapter: createGeminiUc01ModelAdapter({
        ...(options.env ? { env: options.env } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
      ...(options.env ? { env: options.env } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });

  let primary = buildPort(options.repoRoot);
  let mirrored: ConsoleUc01Port | undefined;
  return {
    async startTriage(input) {
      const res = await primary.startTriage(input);
      if (!res.ok && res.reasonCode === 'SNAPSHOT_TOO_LARGE' && !mirrored) {
        const mirrorRoot = buildTrackedWorkspaceMirror(options.repoRoot);
        if (mirrorRoot) {
          mirrored = buildPort(mirrorRoot);
          primary = mirrored;
          return mirrored.startTriage(input);
        }
      }
      return res;
    },
    getTriage(id) {
      return primary.getTriage(id);
    },
    answerTriage(input) {
      return primary.answerTriage(input);
    },
  };
}

function runGitText(repoRoot: string, args: readonly string[]): { readonly ok: true; readonly text: string } | { readonly ok: false } {
  try {
    const text = execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: MAX_REVIEW_DIFF_BYTES * 2,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, text };
  } catch {
    return { ok: false };
  }
}

interface RawReviewOutput extends Record<string, unknown> {
  readonly status?: unknown;
  readonly findings?: unknown;
}

export function createLiveUc06Port(options: { readonly repoRoot: string; readonly env?: Readonly<Record<string, string | undefined>>; readonly fetch?: typeof globalThis.fetch }): ConsoleUc06Port {
  return {
    async runReview(input) {
      const gemini = resolveLiveGeminiConfig(options.env);
      if (!gemini) {
        return { ok: false, status: 'blocked', reasonCode: 'GEMINI_API_KEY_MISSING' };
      }
      const req = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
      const suppliedDiff = typeof req['diff'] === 'string' ? req['diff'].trim() : '';
      const rawRange = typeof req['gitRange'] === 'string' ? req['gitRange'].trim() : '';
      const criteria = typeof req['criteria'] === 'string' ? req['criteria'].trim() : '';

      let source = 'supplied diff';
      let diffText = suppliedDiff;
      if (!diffText) {
        if (rawRange) {
          if (!SAFE_GIT_RANGE.test(rawRange)) {
            return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_GIT_RANGE' };
          }
          source = `git diff ${rawRange}`;
          const diffRes = runGitText(options.repoRoot, ['diff', rawRange]);
          if (!diffRes.ok) {
            return { ok: false, status: 'blocked', reasonCode: 'GIT_DIFF_FAILED' };
          }
          diffText = diffRes.text;
        } else {
          source = 'git diff HEAD';
          const headDiff = runGitText(options.repoRoot, ['diff', 'HEAD']);
          const workDiff = headDiff.ok ? headDiff : runGitText(options.repoRoot, ['diff']);
          if (!workDiff.ok) {
            return { ok: false, status: 'blocked', reasonCode: 'GIT_DIFF_FAILED' };
          }
          diffText = workDiff.text;
          if (!diffText.trim()) {
            const status = runGitText(options.repoRoot, ['status', '--short']);
            if (!status.ok) {
              return { ok: false, status: 'blocked', reasonCode: 'GIT_STATUS_FAILED' };
            }
            diffText = status.text.trim() ? `No unified diff; git status:\n${status.text.trim()}` : '';
          }
        }
      }

      if (!diffText.trim()) {
        return {
          ok: true,
          value: {
            status: 'accepted',
            source,
            evidenceTier: 'live',
            model: gemini.modelId,
            usage: { inputTokens: 0, outputTokens: 0, billableTokens: 0 },
            findings: [],
          },
        };
      }

      if (Buffer.byteLength(diffText, 'utf8') > MAX_REVIEW_DIFF_BYTES) {
        return { ok: false, status: 'invalid-input', reasonCode: 'DIFF_TOO_LARGE' };
      }

      const prompt = [
        'You are a senior code reviewer. Review the following diff and return ONLY a JSON object:',
        '{"status":"accepted"|"changes-requested","findings":[{"file":"path/to/file","line":1,"side":"new"|"old","severity":"error"|"warn"|"info","message":"concise actionable finding"}]}',
        'If there are no blocking or noteworthy issues, return {"status":"accepted","findings":[]}.',
        criteria ? `Additional review focus: ${criteria}` : '',
        `Diff:\n${diffText}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const res = await callGeminiJson<RawReviewOutput>({
        config: gemini,
        prompt,
        maxOutputTokens: 2048,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      if (!res.ok) {
        return { ok: false, status: 'blocked', reasonCode: res.reasonCode };
      }

      const rawFindings = Array.isArray(res.data.findings) ? res.data.findings : [];
      const findings = rawFindings
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
        .map(item => ({
          file: typeof item['file'] === 'string' ? item['file'] : 'unknown',
          line: typeof item['line'] === 'number' && Number.isFinite(item['line']) ? Math.max(1, Math.trunc(item['line'])) : 1,
          side: item['side'] === 'old' ? 'old' : 'new',
          severity: item['severity'] === 'error' ? 'error' : item['severity'] === 'info' ? 'info' : 'warn',
          message: typeof item['message'] === 'string' ? item['message'] : '',
        }))
        .filter(item => item.message.length > 0);

      const status = res.data.status === 'accepted' && findings.length === 0 ? 'accepted' : 'changes-requested';
      return {
        ok: true,
        value: {
          status,
          source,
          evidenceTier: 'live',
          model: res.model,
          usage: {
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            billableTokens: res.usage.totalTokens,
          },
          findings,
        },
      };
    },
  };
}

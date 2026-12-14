/**
 * Live Gemini-backed UC-01 (Issue Triage) and UC-06 (Code Review) ports for `workspace-ui --live`.
 */

import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ConsoleUc01Port } from './console-server.ts';
import { DEFAULT_UC01_CATALOG } from './uc01-http-support.ts';
import type { ConsoleUc06Port } from './uc06-http.ts';
import { callGeminiJson, resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';

const MAX_REVIEW_DIFF_BYTES = 48 * 1024;
const SAFE_GIT_RANGE = /^[A-Za-z0-9._/~^-]{1,128}(?:\.\.\.?[A-Za-z0-9._/~^-]{1,128})?$/u;

interface LiveUc01Proposal extends Record<string, unknown> {
  readonly label?: string;
  readonly classification?: string;
  readonly severity?: string;
  readonly destination?: string;
  readonly summary?: string;
  readonly rationale?: string;
  readonly missingInfo?: readonly string[];
  readonly questions?: readonly string[];
}

export function createLiveUc01Port(options: {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
}): ConsoleUc01Port {
  const uc01Store = join(options.storeRoot, 'uc01-live');
  mkdirSync(uc01Store, { recursive: true });
  const sessions = new Map<string, Record<string, unknown>>();
  const idempotency = new Map<string, Record<string, unknown>>();

  async function assess(issueTitle: string, issueBody: string, answers: readonly unknown[] = []) {
    const gemini = resolveLiveGeminiConfig(options.env);
    if (!gemini) {
      return { ok: false as const, status: 'blocked' as const, reasonCode: 'GEMINI_API_KEY_MISSING' };
    }
    const classes = DEFAULT_UC01_CATALOG.classifications.map(c => c.id).join('|');
    const dests = DEFAULT_UC01_CATALOG.destinations.map(d => d.id).join('|');
    const prompt = [
      'You are the UC-01 Issue Triage classifier. Return ONLY a single JSON object:',
      `{"label":"ready-for-agent|needs-info","classification":"${classes}","severity":"P0|P1|P2|P3","destination":"${dests}","summary":"concise triage summary","rationale":"evidence-backed reason","missingInfo":["optional missing details"],"questions":["optional follow-up questions"]}`,
      `Issue Title: ${issueTitle.slice(0, 200)}`,
      `Issue Body: ${issueBody.slice(0, 2000)}`,
      ...(answers.length ? [`Prior Answers: ${JSON.stringify(answers).slice(0, 1000)}`] : []),
    ].join('\n');

    const res = await callGeminiJson<LiveUc01Proposal>({
      config: gemini,
      prompt,
      maxOutputTokens: 512,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    if (!res.ok) {
      return { ok: false as const, status: 'blocked' as const, reasonCode: res.reasonCode };
    }
    const data = res.data;
    const totalTokens = Math.max(0, Math.trunc(res.usage.inputTokens)) + Math.max(0, Math.trunc(res.usage.outputTokens));
    return {
      ok: true as const,
      value: {
        status: 'completed',
        evidenceTier: 'live',
        model: gemini.modelId,
        label: typeof data.label === 'string' ? data.label : 'ready-for-agent',
        classification: typeof data.classification === 'string' ? data.classification : 'bug',
        severity: typeof data.severity === 'string' ? data.severity : 'P2',
        destination: typeof data.destination === 'string' ? data.destination : 'ready-for-agent',
        summary: typeof data.summary === 'string' ? data.summary : 'Issue assessed.',
        rationale: typeof data.rationale === 'string' ? data.rationale : '',
        missingInfo: Array.isArray(data.missingInfo) ? data.missingInfo : [],
        questions: Array.isArray(data.questions) ? data.questions : [],
        usage: {
          inputTokens: res.usage.inputTokens,
          outputTokens: res.usage.outputTokens,
          totalTokens,
        },
      },
    };
  }

  return {
    async startTriage(input) {
      const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const idemKey = typeof body['idempotencyKey'] === 'string' ? body['idempotencyKey'].trim() : '';
      const cached = idemKey ? idempotency.get(idemKey) : undefined;
      if (cached) {
        return { ok: true, value: cached };
      }
      const issue = (body['issue'] && typeof body['issue'] === 'object' ? body['issue'] : {}) as Record<string, unknown>;
      const title = typeof issue['title'] === 'string' ? issue['title'].trim() : '';
      const rawBody = typeof issue['originalReport'] === 'string' ? issue['originalReport'] : typeof issue['body'] === 'string' ? issue['body'] : '';
      if (!title && !rawBody.trim()) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_ISSUE' };
      }
      const assessed = await assess(title || rawBody.slice(0, 120), rawBody || title);
      if (!assessed.ok) return assessed;
      const sessionId = `triage-${createHash('sha256').update(randomUUID()).digest('hex').slice(0, 16)}`;
      const record = { sessionId, ...assessed.value };
      sessions.set(sessionId, record);
      if (idemKey) idempotency.set(idemKey, record);
      return { ok: true, value: record };
    },
    getTriage(id) {
      const found = sessions.get(id);
      return found ? { ok: true, value: found } : { ok: false, status: 'not-found', reasonCode: 'NOT_FOUND' };
    },
    async answerTriage(input) {
      const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
      const sessionId = typeof body['sessionId'] === 'string' ? body['sessionId'] : '';
      const existing = sessions.get(sessionId);
      if (!existing) return { ok: false, status: 'not-found', reasonCode: 'NOT_FOUND' };
      const answers = Array.isArray(body['answers']) ? body['answers'] : [];
      const assessed = await assess(String(existing['summary'] ?? ''), String(existing['rationale'] ?? ''), answers);
      if (!assessed.ok) return assessed;
      const updated = { sessionId, ...assessed.value };
      sessions.set(sessionId, updated);
      return { ok: true, value: updated };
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

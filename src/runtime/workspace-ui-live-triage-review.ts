import { execFileSync } from 'node:child_process';
import type { ConsoleUc06Port } from './reviewer-http.ts';
import { callGeminiJson, resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';

const MAX_REVIEW_DIFF_BYTES = 48 * 1024;
const SAFE_GIT_RANGE = /^[A-Za-z0-9._/~^-]{1,128}(?:\.\.\.?[A-Za-z0-9._/~^-]{1,128})?$/u;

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
        'Write all finding messages in English. Preserve quoted code and file paths exactly.',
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

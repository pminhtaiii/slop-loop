/**
 * Shared Gemini API helper and `.env` loader for `workspace-ui --live`.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_GEMINI_ENDPOINT_BASE, DEFAULT_GEMINI_MODEL_ID } from './question-provider-gemini.ts';

export interface LiveGeminiConfig {
  readonly apiKey: string;
  readonly modelId: string;
  readonly endpointBase: string;
}

export interface GeminiJsonResult<T> {
  readonly ok: true;
  readonly data: T;
  readonly model: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number; readonly totalTokens: number };
}

export interface GeminiJsonFailure {
  readonly ok: false;
  readonly reasonCode: string;
  readonly message: string;
}

/** Loads `.env` from `repoRoot` into `targetEnv` without overriding already-set variables. */
export function loadWorkspaceEnv(repoRoot: string, targetEnv: Record<string, string | undefined> = process.env): void {
  const envPath = join(repoRoot, '.env');
  if (!existsSync(envPath)) return;
  const raw = readFileSync(envPath, 'utf8');
  for (const rawLine of raw.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line
      .slice(0, eq)
      .trim()
      .replace(/^export\s+/u, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key)) continue;
    if (targetEnv[key] !== undefined && targetEnv[key] !== '') continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    targetEnv[key] = value;
  }
}

export function resolveLiveGeminiConfig(env: Readonly<Record<string, string | undefined>> = process.env): LiveGeminiConfig | undefined {
  const apiKey = env['GEMINI_API_KEY']?.trim() || env['GOOGLE_API_KEY']?.trim() || '';
  if (!apiKey) return undefined;
  const modelId = env['GEMINI_MODEL_ID']?.trim() || DEFAULT_GEMINI_MODEL_ID;
  const endpointBase = env['GEMINI_ENDPOINT_BASE']?.trim() || DEFAULT_GEMINI_ENDPOINT_BASE;
  return { apiKey, modelId, endpointBase };
}

function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '')
    .trim();
}

export async function callGeminiJson<T extends Record<string, unknown>>(options: {
  readonly config: LiveGeminiConfig;
  readonly prompt: string;
  readonly systemInstruction?: string;
  readonly maxOutputTokens?: number;
  readonly thinkingBudget?: number;
  readonly timeoutMs?: number;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<GeminiJsonResult<T> | GeminiJsonFailure> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const url = `${options.config.endpointBase.replace(/\/+$/u, '')}/${encodeURIComponent(options.config.modelId)}:generateContent`;
  const body = {
    ...(options.systemInstruction ? { systemInstruction: { parts: [{ text: options.systemInstruction }] } } : {}),
    contents: [{ role: 'user', parts: [{ text: options.prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      maxOutputTokens: options.maxOutputTokens ?? 2048,
      temperature: 0.2,
      ...(options.thinkingBudget !== undefined ? { thinkingConfig: { thinkingBudget: options.thinkingBudget } } : {}),
    },
  };

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': options.config.apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 60_000),
    });
  } catch (error) {
    return {
      ok: false,
      reasonCode: 'GEMINI_NETWORK_ERROR',
      message: error instanceof Error ? error.message : 'Failed to reach Gemini API.',
    };
  }

  const rawText = await response.text();
  if (!response.ok) {
    return {
      ok: false,
      reasonCode: `GEMINI_HTTP_${response.status}`,
      message: rawText.slice(0, 400) || `Gemini returned HTTP ${response.status}.`,
    };
  }

  let parsedPayload: Record<string, unknown>;
  try {
    parsedPayload = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return { ok: false, reasonCode: 'GEMINI_INVALID_JSON', message: 'Gemini response envelope was not valid JSON.' };
  }

  const candidates = Array.isArray(parsedPayload['candidates']) ? parsedPayload['candidates'] : [];
  const first = candidates[0] as Record<string, unknown> | undefined;
  const content = first?.['content'] as Record<string, unknown> | undefined;
  const parts = Array.isArray(content?.['parts']) ? content['parts'] : [];
  const text = parts
    .map(part => (part && typeof part === 'object' && typeof (part as Record<string, unknown>)['text'] === 'string' ? (part as Record<string, unknown>)['text'] : ''))
    .join('\n')
    .trim();
  if (!text) {
    return { ok: false, reasonCode: 'GEMINI_EMPTY_RESPONSE', message: 'Gemini returned no text content.' };
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(stripJsonFences(text)) as unknown;
  } catch {
    return { ok: false, reasonCode: 'GEMINI_OUTPUT_NOT_JSON', message: 'Gemini model output could not be parsed as JSON.' };
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    return { ok: false, reasonCode: 'GEMINI_OUTPUT_INVALID_OBJECT', message: 'Gemini model output must be a JSON object.' };
  }
  const data = decoded as T;

  const usageMeta = (parsedPayload['usageMetadata'] ?? {}) as Record<string, unknown>;
  const inputTokens = typeof usageMeta['promptTokenCount'] === 'number' ? usageMeta['promptTokenCount'] : 0;
  const outputTokens = typeof usageMeta['candidatesTokenCount'] === 'number' ? usageMeta['candidatesTokenCount'] : 0;
  const totalTokens = typeof usageMeta['totalTokenCount'] === 'number' ? usageMeta['totalTokenCount'] : inputTokens + outputTokens;

  return {
    ok: true,
    data,
    model: options.config.modelId,
    usage: { inputTokens, outputTokens, totalTokens },
  };
}

/**
 * Materializes git-tracked files into a clean temporary mirror when a workspace
 * contains untracked build/tool directories (e.g. `dist/`, `.agent-work/`) that
 * exceed UC-01/UC-02 raw directory snapshot scan limits.
 */
export function buildTrackedWorkspaceMirror(repoRoot: string): string | undefined {
  let rawFiles = '';
  try {
    rawFiles = execFileSync('git', ['ls-files', '-z'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return undefined;
  }
  const files = rawFiles.split('\0').filter(Boolean);
  if (files.length === 0) return undefined;
  const repoDigest = createHash('sha256').update(repoRoot).digest('hex').slice(0, 16);
  const mirrorRoot = join(tmpdir(), 'slop-loop-live-mirror', repoDigest);
  rmSync(mirrorRoot, { recursive: true, force: true });
  mkdirSync(mirrorRoot, { recursive: true });
  for (const rel of files) {
    const src = resolve(repoRoot, rel);
    if (!existsSync(src)) continue;
    const dst = resolve(mirrorRoot, rel);
    mkdirSync(dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
  return mirrorRoot;
}

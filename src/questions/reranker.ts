/** Cross-encoder reranker port and local quantized ONNX adapter for Stage 2 UC-02 retrieval. */
import { isAbsolute } from 'node:path';
import { readPinnedModelArtifacts } from './embedding.ts';

export interface QuestionRerankerProfile {
  readonly id: string;
  readonly maxTokens: number;
}

export interface QuestionRerankerCandidate {
  readonly chunkId: string;
  readonly text: string;
}

export type QuestionRerankerResult = { readonly status: 'ok'; readonly scores: readonly number[] } | { readonly status: 'cancelled' | 'invalid' | 'unavailable' };

export interface QuestionRerankerPort {
  readonly profile: QuestionRerankerProfile;
  score(query: string, candidates: readonly QuestionRerankerCandidate[], signal?: AbortSignal, deadlineEpochMs?: number): Promise<QuestionRerankerResult>;
  release?(): Promise<void>;
}

/** Numerically stable logistic sigmoid mapping raw cross-encoder logits to [0, 1]. */
export function sigmoidScore(logit: number): number {
  if (!Number.isFinite(logit)) throw new RangeError('Invalid non-finite reranker logit');
  const score = logit >= 0 ? 1 / (1 + Math.exp(-logit)) : Math.exp(logit) / (1 + Math.exp(logit));
  return Math.max(0, Math.min(1, score));
}

function validProfile(profile: QuestionRerankerProfile): QuestionRerankerProfile {
  if (!profile || typeof profile.id !== 'string' || !profile.id.trim() || !Number.isSafeInteger(profile.maxTokens) || profile.maxTokens < 1) {
    throw new TypeError('Invalid reranker profile');
  }
  return Object.freeze({ id: profile.id, maxTokens: profile.maxTokens });
}

function validInputs(query: string, candidates: readonly QuestionRerankerCandidate[]): boolean {
  if (typeof query !== 'string' || !query.isWellFormed() || !query.trim()) return false;
  if (!Array.isArray(candidates) || candidates.length === 0) return false;
  return candidates.every(candidate => candidate && typeof candidate.chunkId === 'string' && candidate.chunkId.length > 0 && typeof candidate.text === 'string' && candidate.text.isWellFormed());
}

/** Wraps a deterministic or ONNX logit scorer with strict validation, abort/deadline checks, optional release, and sigmoid normalization. */
export function createControlledQuestionReranker(
  profile: QuestionRerankerProfile,
  scorer: (query: string, candidates: readonly QuestionRerankerCandidate[], signal?: AbortSignal, deadlineEpochMs?: number) => readonly number[] | Promise<readonly number[]>,
  onRelease?: () => Promise<void> | void,
): QuestionRerankerPort {
  const pinned = validProfile(profile);
  return Object.freeze({
    profile: pinned,
    async score(query: string, candidates: readonly QuestionRerankerCandidate[], signal?: AbortSignal, deadlineEpochMs?: number): Promise<QuestionRerankerResult> {
      if (deadlineEpochMs !== undefined && !Number.isFinite(deadlineEpochMs)) return { status: 'invalid' };
      if (signal?.aborted || (deadlineEpochMs !== undefined && Date.now() >= deadlineEpochMs)) return { status: 'cancelled' };
      if (!validInputs(query, candidates)) return { status: 'invalid' };
      try {
        const raw = await scorer(query, candidates, signal, deadlineEpochMs);
        if (signal?.aborted || (deadlineEpochMs !== undefined && Date.now() >= deadlineEpochMs)) return { status: 'cancelled' };
        if (!Array.isArray(raw) || raw.length !== candidates.length || raw.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
          return { status: 'invalid' };
        }
        return { status: 'ok', scores: Object.freeze(raw.map(sigmoidScore)) };
      } catch {
        return { status: signal?.aborted || (deadlineEpochMs !== undefined && Date.now() >= deadlineEpochMs) ? 'cancelled' : 'unavailable' };
      }
    },
    async release(): Promise<void> {
      await onRelease?.();
    },
  });
}

export type LocalQuestionRerankerVariant = 'jina-reranker-v2-base-multilingual' | 'bge-reranker-v2-m3';
export type LocalQuestionRerankerOnnxPath = 'onnx/model_quantized.onnx' | 'onnx/model_int8.onnx';
export const DEFAULT_LOCAL_RERANKER_VARIANT: LocalQuestionRerankerVariant = 'jina-reranker-v2-base-multilingual';
export const DEFAULT_LOCAL_RERANKER_ONNX_PATH: LocalQuestionRerankerOnnxPath = 'onnx/model_quantized.onnx';

const LOCAL_RERANKER_VARIANTS: Readonly<Record<LocalQuestionRerankerVariant, { readonly maxTokens: number; readonly maxModelBytes: number }>> = {
  'jina-reranker-v2-base-multilingual': { maxTokens: 1024, maxModelBytes: 600 * 1024 * 1024 },
  'bge-reranker-v2-m3': { maxTokens: 1024, maxModelBytes: 700 * 1024 * 1024 },
};

function extractScalarLogit(output: Readonly<Record<string, unknown>>): number | undefined {
  const tensor = output['logits'] ?? Object.values(output)[0];
  if (!tensor || typeof tensor !== 'object') return undefined;
  const typed = tensor as { readonly type?: unknown; readonly dims?: unknown; readonly data?: unknown };
  if (typed.type !== 'float32' || !Array.isArray(typed.dims)) return undefined;
  const validShape = (typed.dims.length === 1 && typed.dims[0] === 1) || (typed.dims.length === 2 && typed.dims[0] === 1 && typed.dims[1] === 1);
  if (!validShape || !(typed.data instanceof Float32Array) || typed.data.length < 1) return undefined;
  const value = typed.data[0];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Loads a host-pinned quantized cross-encoder ONNX reranker outside target roots.
 * The pin is SHA-256 over the concatenated SHA-256 digests of tokenizer.json,
 * tokenizer_config.json, and the selected ONNX weights file, in that order.
 */
export async function loadLocalQuestionReranker(
  directory: string,
  artifactDigest: string,
  variant: LocalQuestionRerankerVariant = DEFAULT_LOCAL_RERANKER_VARIANT,
  onnxRelativePath: LocalQuestionRerankerOnnxPath = DEFAULT_LOCAL_RERANKER_ONNX_PATH,
): Promise<QuestionRerankerPort> {
  const spec = LOCAL_RERANKER_VARIANTS[variant];
  if (!isAbsolute(directory) || !/^[0-9a-f]{64}$/.test(artifactDigest) || !spec || (onnxRelativePath !== 'onnx/model_quantized.onnx' && onnxRelativePath !== 'onnx/model_int8.onnx')) {
    throw new TypeError('Local reranker requires a host artifact directory, digest, and supported ONNX path');
  }
  const { tokenizerJson, tokenizerConfig, weights } = await readPinnedModelArtifacts(directory, artifactDigest, onnxRelativePath, spec.maxModelBytes);
  const { XLMRobertaTokenizer } = await import('@huggingface/transformers');
  const { InferenceSession, Tensor: OrtTensor } = await import('onnxruntime-node');
  const tokenizer = new XLMRobertaTokenizer(JSON.parse(tokenizerJson.toString('utf8')), JSON.parse(tokenizerConfig.toString('utf8')));
  const model = await InferenceSession.create(weights, { executionProviders: ['cpu'] });
  const needsTokenTypeIds = model.inputNames.includes('token_type_ids');

  return createControlledQuestionReranker(
    { id: `${variant}/q8/cross-encoder/1:${artifactDigest}`, maxTokens: spec.maxTokens },
    async (query, candidates, signal, deadlineEpochMs) => {
      const expired = () => Boolean(signal?.aborted) || (deadlineEpochMs !== undefined && Date.now() >= deadlineEpochMs);
      const logits: number[] = [];
      for (const candidate of candidates) {
        if (expired()) throw new Error('Reranker aborted');
        const encoded = tokenizer(query, {
          text_pair: candidate.text,
          add_special_tokens: true,
          truncation: true,
          max_length: spec.maxTokens,
          padding: false,
        });
        const feeds: Record<string, InstanceType<typeof OrtTensor>> = {
          input_ids: encoded.input_ids.ort_tensor,
          attention_mask: encoded.attention_mask.ort_tensor,
        };
        if (needsTokenTypeIds) {
          feeds['token_type_ids'] = new OrtTensor('int64', new BigInt64Array(encoded.input_ids.size), encoded.input_ids.dims);
        }
        if (expired()) throw new Error('Reranker aborted');
        const output = await model.run(feeds, model.outputNames, {
          // The pinned Node backend reads the tag in its queued callback, before executing the graph.
          get tag() {
            if (expired()) throw new Error('Reranker aborted');
            return '';
          },
        });
        if (expired()) throw new Error('Reranker aborted');
        const logit = extractScalarLogit(output);
        if (logit === undefined) throw new Error('Invalid reranker model output tensor');
        logits.push(logit);
      }
      return logits;
    },
    () => model.release(),
  );
}

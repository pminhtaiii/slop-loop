/** Parse Studio launch flags independently from server composition. */
import type { WorkspaceUiCliArgs } from './workspace-ui.ts';
import type { LiveUc02ArtifactOverrides } from '../runtime/workspace-ui-live-questions.ts';
import { requireProxyTimeout } from '../runtime/workspace-ui-proxy.ts';
const DEFAULT_PORT = 4173;

export function parseWorkspaceUiArgs(args: readonly string[]): WorkspaceUiCliArgs {
  let targetUrl: string | undefined;
  let hostPath: string | undefined;
  let standalone = false;
  let live = false;
  let token: string | undefined;
  let embedDir: string | undefined;
  let embedDigest: string | undefined;
  let embedVariant: string | undefined;
  let rerankDir: string | undefined;
  let rerankDigest: string | undefined;
  let rerankVariant: string | undefined;
  let rerankOnnxPath: string | undefined;
  let proxyTimeoutMs: number | undefined;
  let repoRoot: string | undefined;
  let storeRoot: string | undefined;
  let port = DEFAULT_PORT;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--target' && i + 1 < args.length) {
      targetUrl = args[++i];
    } else if (arg === '--host' && i + 1 < args.length) {
      hostPath = args[++i];
    } else if (arg === '--repo-root') {
      const value = args[++i];
      if (repoRoot !== undefined || !value?.trim() || value.startsWith('--')) throw new Error('INVALID_REPO_ROOT: expected one --repo-root directory');
      repoRoot = value;
    } else if (arg === '--store-root') {
      const value = args[++i];
      if (storeRoot !== undefined || !value?.trim() || value.startsWith('--')) throw new Error('INVALID_STORE_ROOT: expected one --store-root directory');
      storeRoot = value;
    } else if (arg === '--standalone') {
      standalone = true;
    } else if (arg === '--live') {
      live = true;
    } else if (arg === '--token' && i + 1 < args.length) {
      token = args[++i];
    } else if (arg === '--embed-dir' && i + 1 < args.length) {
      embedDir = args[++i];
    } else if (arg === '--embed-digest' && i + 1 < args.length) {
      embedDigest = args[++i];
    } else if (arg === '--embed-variant' && i + 1 < args.length) {
      embedVariant = args[++i];
    } else if (arg === '--rerank-dir' && i + 1 < args.length) {
      rerankDir = args[++i];
    } else if (arg === '--rerank-digest' && i + 1 < args.length) {
      rerankDigest = args[++i];
    } else if (arg === '--rerank-variant' && i + 1 < args.length) {
      rerankVariant = args[++i];
    } else if (arg === '--rerank-onnx-path' && i + 1 < args.length) {
      rerankOnnxPath = args[++i];
    } else if (arg === '--proxy-timeout-ms' && i + 1 < args.length) {
      const value = args[++i];
      proxyTimeoutMs = requireProxyTimeout(value === '' ? NaN : Number(value));
    } else if (arg === '--port' && i + 1 < args.length) {
      const parsed = Number(args[++i]);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error('INVALID_PORT');
      }
      port = parsed;
    } else {
      throw new Error(`UNKNOWN_ARGUMENT:${arg ?? ''}`);
    }
  }

  if (!targetUrl && !hostPath && !standalone && !live) {
    throw new Error('MISSING_TARGET_OR_HOST');
  }
  if ((targetUrl && hostPath) || (live && standalone)) {
    throw new Error('CONFLICTING_TARGET_AND_HOST');
  }
  const uc02Artifacts: LiveUc02ArtifactOverrides | undefined =
    embedDir !== undefined ||
    embedDigest !== undefined ||
    embedVariant !== undefined ||
    rerankDir !== undefined ||
    rerankDigest !== undefined ||
    rerankVariant !== undefined ||
    rerankOnnxPath !== undefined
      ? { embedDir, embedDigest, embedVariant, rerankDir, rerankDigest, rerankVariant, rerankOnnxPath }
      : undefined;
  return {
    targetUrl,
    hostPath,
    standalone,
    live,
    token,
    port,
    ...(storeRoot === undefined ? {} : { storeRoot }),
    ...(repoRoot !== undefined ? { repoRoot, harnessRoot: process.cwd() } : {}),
    ...(uc02Artifacts ? { uc02Artifacts } : {}),
    ...(proxyTimeoutMs === undefined ? {} : { proxyTimeoutMs }),
  };
}

/**
 * Attempt-bound outcome link persistence and orphan outcome file discovery for UC-03 v0.2 (P-002).
 *
 * Binds `v02/link-outcome-<attemptId>.json` to the single outcome receipt before writing
 * `outcome-<receiptId>.json`, detects corrupted or torn outcomes claiming the active attempt, and
 * keeps unlinked legacy corrupted JSON files non-fatal to active lookup.
 */
import { readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isSafeStorageId } from '../store.ts';
import { isRecord, parseJsonOrNull } from './state-port-v02-evidence-intent.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';

export type AttemptOutcomeFilesResult = { readonly status: 'absent' } | { readonly status: 'corrupt'; readonly reason: string } | { readonly status: 'single'; readonly receiptId: string };

export interface OutcomeAttemptLinkV02 {
  readonly schemaVersion: 1;
  readonly claimId: string;
  readonly attemptId: string;
  readonly receiptId: string;
}

export async function writeOutcomeLink(store: StatePortStore, taskId: string, claimId: string, attemptId: string, receiptId: string): Promise<void> {
  if (!isSafeStorageId(taskId) || !isSafeStorageId(claimId) || !isSafeStorageId(attemptId) || !isSafeStorageId(receiptId)) return;
  const linkPath = store.statePath(taskId, `link-outcome-${attemptId}.json`);
  const existing = await store.readText(linkPath);
  if (existing !== null) {
    const parsed = parseJsonOrNull(existing);
    if (isRecord(parsed) && parsed['schemaVersion'] === 1 && parsed['claimId'] === claimId && parsed['attemptId'] === attemptId && parsed['receiptId'] === receiptId) {
      return;
    }
  }
  await store.writeJson(linkPath, { schemaVersion: 1, claimId, attemptId, receiptId } satisfies OutcomeAttemptLinkV02);
}

export async function inspectAttemptOutcomeFiles(store: StatePortStore, taskId: string, claimId: string, attemptId: string, expectedReceiptId?: string): Promise<AttemptOutcomeFilesResult> {
  if (!isSafeStorageId(taskId) || !isSafeStorageId(claimId) || !isSafeStorageId(attemptId)) {
    return { status: 'absent' };
  }
  let linkedReceiptId: string | undefined;
  const linkText = await store.readText(store.statePath(taskId, `link-outcome-${attemptId}.json`));
  if (linkText !== null) {
    const link = parseJsonOrNull(linkText);
    if (
      !isRecord(link) ||
      Object.keys(link).length !== 4 ||
      link['schemaVersion'] !== 1 ||
      link['claimId'] !== claimId ||
      link['attemptId'] !== attemptId ||
      typeof link['receiptId'] !== 'string' ||
      !isSafeStorageId(link['receiptId'])
    ) {
      return { status: 'corrupt', reason: 'malformed attempt outcome link' };
    }
    linkedReceiptId = link['receiptId'];
    if (expectedReceiptId !== undefined && linkedReceiptId !== expectedReceiptId) {
      return { status: 'corrupt', reason: 'attempt outcome link already bound to another receipt' };
    }
    const linkedText = await store.readText(store.statePath(taskId, `outcome-${linkedReceiptId}.json`));
    if (linkedText !== null) {
      const linkedRaw = parseJsonOrNull(linkedText);
      if (!isRecord(linkedRaw) || linkedRaw['claimId'] !== claimId || linkedRaw['attemptId'] !== attemptId || linkedRaw['receiptId'] !== linkedReceiptId) {
        return { status: 'corrupt', reason: 'linked outcome receipt is unreadable or mismatched' };
      }
    }
  }
  const names = await readdir(dirname(store.statePath(taskId, 'x'))).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
    throw err;
  });
  const outcomeFiles = names.filter(name => name.startsWith('outcome-') && name.endsWith('.json') && isSafeStorageId(name.slice('outcome-'.length, -'.json'.length))).sort();
  const matches: { readonly fileReceiptId: string; readonly raw: Record<string, unknown> }[] = [];
  for (const name of outcomeFiles) {
    const fileReceiptId = name.slice('outcome-'.length, -'.json'.length);
    const text = await store.readText(store.statePath(taskId, name));
    if (text === null) continue;
    const raw = parseJsonOrNull(text);
    if (!isRecord(raw)) continue;
    const claimMatch = raw['claimId'] === claimId;
    const attemptMatch = raw['attemptId'] === attemptId;
    if (claimMatch && attemptMatch) {
      matches.push({ fileReceiptId, raw });
    } else if (claimMatch || attemptMatch) {
      return { status: 'corrupt', reason: 'torn outcome claim/attempt identity' };
    }
  }
  if (matches.length === 0) return { status: 'absent' };
  if (matches.length > 1) return { status: 'corrupt', reason: 'multiple outcome receipts exist for attempt' };
  const match = matches[0];
  if (!match) return { status: 'absent' };
  if (match.raw['receiptId'] !== match.fileReceiptId) {
    return { status: 'corrupt', reason: 'outcome receiptId mismatches filename' };
  }
  if (linkedReceiptId !== undefined && match.fileReceiptId !== linkedReceiptId) {
    return { status: 'corrupt', reason: 'outcome receipt mismatches attempt outcome link' };
  }
  return { status: 'single', receiptId: match.fileReceiptId };
}

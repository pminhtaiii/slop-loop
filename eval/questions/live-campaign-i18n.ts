/** Strict schema validation for optional Vietnamese display-only translations (never affects grading). */

export const LIVE_DISPLAY_VI_VERSION = 'question-campaign-display-vi/1';

export interface LiveCampaignDisplayViV1 {
  readonly schemaVersion: typeof LIVE_DISPLAY_VI_VERSION;
  readonly role: 'display-only';
  readonly affectsGrading: false;
  readonly experimentId: string;
  readonly bindingDigest: string;
  readonly translations: Readonly<Record<string, string>>;
  readonly translator?: {
    readonly provider: string;
    readonly model: string;
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cleanDisplayText(raw: unknown, maxLen = 8192): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/gu, ' ')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/gu, '[REDACTED_KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/gu, '[REDACTED_KEY]')
    .trim()
    .slice(0, maxLen);
}

export function parseDisplayViInput(raw: unknown, expected?: { readonly experimentId: string; readonly bindingDigest: string }): LiveCampaignDisplayViV1 {
  if (!isPlainRecord(raw)) throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_INVALID:root');
  if (raw['schemaVersion'] !== LIVE_DISPLAY_VI_VERSION || raw['role'] !== 'display-only' || raw['affectsGrading'] !== false) {
    throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_INVALID:header');
  }
  const experimentId = cleanDisplayText(raw['experimentId'], 128);
  const bindingDigest = cleanDisplayText(raw['bindingDigest'], 128);
  if (!experimentId || !bindingDigest) throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_INVALID:identity');
  if (expected && (experimentId !== expected.experimentId || bindingDigest !== expected.bindingDigest)) {
    throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_BINDING_MISMATCH');
  }
  const rawMap = raw['translations'];
  if (!isPlainRecord(rawMap)) throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_INVALID:translations');
  const translations: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawMap)) {
    if (typeof v !== 'string') throw new Error('LIVE_CAMPAIGN_DISPLAY_VI_INVALID:translation-entry');
    const cleanVal = cleanDisplayText(v);
    if (k.trim() && cleanVal) {
      translations[k.trim()] = cleanVal;
    }
  }
  let translator: { readonly provider: string; readonly model: string } | undefined;
  if (isPlainRecord(raw['translator'])) {
    const provider = cleanDisplayText(raw['translator']['provider'], 64);
    const model = cleanDisplayText(raw['translator']['model'], 128);
    if (provider && model) translator = { provider, model };
  }
  return {
    schemaVersion: LIVE_DISPLAY_VI_VERSION,
    role: 'display-only',
    affectsGrading: false,
    experimentId,
    bindingDigest,
    translations,
    ...(translator ? { translator } : {}),
  };
}

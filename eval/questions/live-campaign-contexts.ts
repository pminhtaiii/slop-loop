/** Evaluator-only redaction for both cited source and observed request contexts. Never feeds judging policy to runtime. */
import { evaluationPayloadProtected } from './runner-admission.ts';
import { sanitizeCampaignText, type LiveCampaignCitedSnippet } from './live-campaign-state.ts';

export function sanitizeLiveCampaignSnippet(snippet: LiveCampaignCitedSnippet, canaries: readonly string[], secrets: readonly string[]): LiveCampaignCitedSnippet | null {
  if (evaluationPayloadProtected({ ...snippet, excerpt: '' }, canaries)) return null;
  return {
    ...snippet,
    excerpt: snippet.excerpt && !evaluationPayloadProtected(snippet.excerpt, canaries) ? sanitizeCampaignText(snippet.excerpt, secrets) : '[excerpt unavailable]',
  };
}

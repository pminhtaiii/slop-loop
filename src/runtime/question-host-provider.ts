/** Host provider and pricing admission checks extracted from question-host.ts. */
import { createQuestionBudgetLedger } from '../questions/budget.ts';
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import type { QuestionProviderCreation } from './question-provider.ts';

export type QuestionHostProviderValue = Extract<QuestionProviderCreation, { ok: true }>['value'];

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;

export function assertValidQuestionHostProvider(provider: QuestionHostProviderValue, tier: 'controlled' | 'host', refreshProfile: QuestionBudgetProfileV1): void {
  if (
    !provider ||
    typeof provider.counter?.countRequest !== 'function' ||
    typeof provider.transport?.send !== 'function' ||
    provider.transport.enforcesOutputTokenCap !== true ||
    provider.transport.kind !== tier ||
    (tier === 'host' && provider.counter.kind === 'controlled')
  ) {
    throw new TypeError('QUESTION_HOST_CONFIG_INVALID');
  }
  const pricingCheck = createQuestionBudgetLedger(refreshProfile, { pricing: provider.pricing });
  if (
    !pricingCheck.ok ||
    !ID_RE.test(provider.providerId) ||
    !ID_RE.test(provider.modelId) ||
    !['controlled', 'host'].includes(provider.transport.kind) ||
    !['controlled', 'exact-provider', 'certified-upper-bound'].includes(provider.counter.kind) ||
    (provider.counter.kind !== 'controlled' && (provider.counter.providerId !== provider.providerId || provider.counter.modelId !== provider.modelId)) ||
    (provider.counter.kind === 'certified-upper-bound' && (!provider.counter.certificationId || !ID_RE.test(provider.counter.certificationId))) ||
    (tier === 'host' && provider.providerId === 'google-ai-studio' && typeof provider.counter.countRequestExact !== 'function')
  ) {
    throw new TypeError('QUESTION_HOST_PROVIDER_INVALID');
  }
}

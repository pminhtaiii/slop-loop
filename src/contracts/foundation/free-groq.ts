/** Operator-pinned identity for the confirmed free-only Groq registration.
 * Zero is a hard ceiling. A spent paid budget can never acquire this identity.
 */
export const FREE_GROQ = 'groq-free-only-v1';

export function freeGroqIdentity(providerId: unknown, modelId: unknown, configId: unknown): boolean {
  return configId === FREE_GROQ && providerId === 'provider-groq' && (modelId === 'openai/gpt-oss-120b' || modelId === 'openai/gpt-oss-20b');
}

export function freeGroqPricing(pricing: { inputRate: number; outputRate: number; cacheRate: number; overheadRate: number; denominator: number }): boolean {
  return (
    'pricingId' in pricing &&
    pricing.pricingId === FREE_GROQ &&
    Number.isSafeInteger(pricing.denominator) &&
    pricing.denominator > 0 &&
    pricing.inputRate === 0 &&
    pricing.outputRate === 0 &&
    pricing.cacheRate === 0 &&
    pricing.overheadRate === 0
  );
}

interface CostLedger {
  readonly kind: string;
  readonly scope: string;
  readonly configurationId: string;
  readonly limit: number;
  readonly consumed: number;
  readonly reservations: readonly unknown[];
}

export function zeroCostLedgers(configId: string, maxCostUsd: number, ledgers: readonly CostLedger[]): boolean {
  if (configId !== FREE_GROQ || maxCostUsd !== 0) return false;
  const costs = ledgers.filter(item => item.kind === 'cost');
  return (
    costs.length === 2 &&
    ['task', 'run'].every(scope => costs.some(item => item.scope === scope && item.configurationId === configId && item.limit === 0 && item.consumed === 0 && item.reservations.length === 0))
  );
}

/** Shared by plan, patch and reviewer admissions before any provider request is constructed. */
export function permitsProviderCost(
  ceiling: number,
  task: { configId: string; budgetLimits: { maxCostUsd: number } },
  ledgers: readonly CostLedger[],
  pricing: Parameters<typeof freeGroqPricing>[0] & { pricingId: string },
  provider: { providerId: string; modelId: string },
  ownerConfigId: string,
): boolean {
  if (ceiling === 0) {
    return zeroCostLedgers(task.configId, task.budgetLimits.maxCostUsd, ledgers) && freeGroqPricing(pricing) && freeGroqIdentity(provider.providerId, provider.modelId, ownerConfigId);
  }
  return Number.isFinite(ceiling) && ceiling > 0 && pricing.pricingId !== FREE_GROQ && task.configId !== FREE_GROQ && ownerConfigId !== FREE_GROQ;
}

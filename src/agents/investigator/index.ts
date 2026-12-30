/** The Investigator consumes a bounded read-only diagnostic turn. No repository or execution port. */
import type { ModelPortV02, ProviderRequest, SourceEvidence, TaskState, ProviderAdmissionContextV02 } from '../../contracts/foundation/uc03.ts';
import { validateProposal, type Proposal } from './proposal.ts';

export type Investigation = { proposal: Proposal } | { reason: 'insufficient-evidence' | 'invalid-plan' | 'investigator-unavailable' };
export async function investigate(
  model: ModelPortV02,
  state: TaskState,
  evidence: readonly SourceEvidence[],
  request: ProviderRequest,
  context: ProviderAdmissionContextV02,
  scope: readonly string[],
  checks: readonly string[],
  sensitive: (value: string) => boolean,
): Promise<Investigation> {
  if (state.node !== 'Investigate' || !state.evidenceRefs.length || request.purpose !== 'propose-plan' || !evidence.length) return { reason: 'insufficient-evidence' };
  const response = await model.propose(state, evidence, request, context);
  if (response.outcome !== 'observed') return { reason: 'investigator-unavailable' };
  const result = response.result;
  if (!result || typeof result !== 'object' || !('proposal' in result)) return { reason: 'invalid-plan' };
  const item = result.proposal;
  if (!item || typeof item !== 'object' || !('content' in item) || typeof item.content !== 'string' || sensitive(item.content)) return { reason: 'invalid-plan' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(item.content);
  } catch (error) {
    if (error instanceof SyntaxError) return { reason: 'invalid-plan' };
    throw error;
  }
  if (parsed && typeof parsed === 'object' && 'clarify' in parsed && parsed.clarify === true) return { reason: 'insufficient-evidence' };
  const proposal = validateProposal(parsed, scope, checks);
  return proposal ? { proposal } : { reason: 'invalid-plan' };
}

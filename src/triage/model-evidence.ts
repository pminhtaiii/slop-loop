function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

type DerivedEvidence = { ok: true; proposal: Record<string, unknown> & { evidenceIds: string[] } } | { ok: false; reasonCode: 'invalid-model-output' | 'invalid-evidence-reference' };

// Only for parsed provider JSON. The assessor still validates the full proposal and registry.
export function deriveModelEvidence(proposal: unknown, admitted: ReadonlySet<string>): DerivedEvidence {
  const malformed = { ok: false, reasonCode: 'invalid-model-output' } as const;
  if (!record(proposal) || !Array.isArray(proposal.assertions) || !record(proposal.severity)) return malformed;
  const { functionality, affectedUsers, workaround } = proposal.severity;
  const references = new Set<string>();
  for (const item of [...proposal.assertions, functionality, affectedUsers, workaround]) {
    if (!record(item) || !Array.isArray(item.evidenceIds)) return malformed;
    for (const id of item.evidenceIds) {
      if (typeof id !== 'string') return malformed;
      if (!admitted.has(id)) return { ok: false, reasonCode: 'invalid-evidence-reference' } as const;
      references.add(id);
    }
  }
  // Legacy summaries may be stale. Validate their IDs, but never use them to support a claim.
  if ('evidenceIds' in proposal) {
    const ids = proposal.evidenceIds;
    if (!Array.isArray(ids) || ids.length > 48 || ids.some(id => typeof id !== 'string')) return malformed;
    if (ids.some(id => !admitted.has(id))) return { ok: false, reasonCode: 'invalid-evidence-reference' } as const;
  }
  return { ok: true, proposal: { ...proposal, evidenceIds: [...references] } } as const;
}

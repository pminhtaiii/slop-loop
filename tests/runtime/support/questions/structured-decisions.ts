/** Synthetic notification-domain decisions, independent from live evaluation inventories or gold answers. */
export const structuredEvidence = { evidenceId: 'source-notification', range: { startLine: 17, endLine: 19 } };
export const structuredClaim = { claimId: 'notification-return', text: 'The inspected handler returns its message.', kind: 'observation', evidence: [structuredEvidence] };
export const validStructuredDecisions = [
  { kind: 'list', path: '.' },
  { kind: 'list', path: 'src', cursor: 'issued-cursor' },
  { kind: 'search', query: 'delivery' },
  { kind: 'search', query: 'delivery', pathPrefix: '.' },
  { kind: 'search', query: 'delivery', cursor: 'issued-cursor' },
  { kind: 'search', query: 'delivery', pathPrefix: 'src', cursor: 'issued-cursor' },
  { kind: 'read', path: 'src/notifications.py', startLine: 17, endLine: 19 },
  { kind: 'answer', claims: [structuredClaim], limitations: [] },
  { kind: 'answer', claims: [{ ...structuredClaim, kind: 'inference' }], limitations: ['The downstream handler remains uninspected.'] },
  { kind: 'clarify', question: 'Which channel?', explanation: 'The notification channel is unspecified.', unresolvedReferents: ['notification channel'] },
  { kind: 'insufficient', explanation: 'The downstream implementation is unavailable.' },
  { kind: 'insufficient', explanation: 'The downstream implementation is unavailable.', claims: [] },
  { kind: 'insufficient', explanation: 'The downstream implementation is unavailable.', claims: [structuredClaim] },
  { kind: 'absence', explanation: 'Request complete host verification for this static lookup.' },
] as const;

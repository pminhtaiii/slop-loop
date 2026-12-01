/** Read-only journal reload for a fresh receiver (owner decision 2, 2026-11-30). */
import type { AdmissionContextV02, AttemptOutcomeReceiptV02, AttemptReceiptV02, ClaimReceiptV02 } from './ports.ts';

/**
 * The task's open claim, the admission it was minted under, its attempt and the exact stored outcome
 * receipt, or `absent` when nothing is recoverable. The lookup never writes the journal.
 */
export type OpenOutcomeLookupV02 =
  | {
      readonly outcome: 'committed';
      /** Recovery cannot rebind without the admission the claim was minted under. */
      readonly admission: AdmissionContextV02;
      readonly claim: ClaimReceiptV02;
      readonly attempt: AttemptReceiptV02;
      readonly outcomeReceipt: AttemptOutcomeReceiptV02;
    }
  | { readonly outcome: 'absent' };

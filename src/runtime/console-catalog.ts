/** Read-only catalog projection from host-owned evaluation metadata. */
import type { CatalogEntry } from './evaluation-profile.ts';
import { DIGEST } from './evaluation-service.ts';

export interface ConsoleCatalogMetadata {
  readonly profileId?: string | undefined;
  readonly model?: string | undefined;
  readonly repositoryIds?: readonly string[] | undefined;
  readonly checkSetIds?: readonly string[] | undefined;
}

/** Copies admitted identifiers without granting scope or exposing fixture paths. */
export function consoleCatalogView(catalog: readonly CatalogEntry[], metadata: ConsoleCatalogMetadata): Readonly<Record<string, unknown>> {
  return Object.freeze({
    profileId: metadata.profileId ?? 'uc03-runtime-evaluation-v1',
    ...(metadata.model === undefined ? {} : { model: metadata.model }),
    ...(metadata.repositoryIds === undefined ? {} : { repositoryIds: Object.freeze([...metadata.repositoryIds]) }),
    ...(metadata.checkSetIds === undefined ? {} : { checkSetIds: Object.freeze([...metadata.checkSetIds]) }),
    cases: Object.freeze(
      catalog.map(entry =>
        Object.freeze({
          caseId: entry.caseId,
          catalogEntryId: entry.catalogEntryId,
          version: entry.version,
          caseDigest: entry.caseDigest,
          publicTaskDigest: entry.publicTaskDigest,
          initialRepositoryDigest: entry.initialRepositoryDigest,
          graderVersion: entry.grader.version,
          graderDigest: entry.grader.digest,
          ready: [entry.caseDigest, entry.publicTaskDigest, entry.initialRepositoryDigest, entry.grader.digest].every(value => DIGEST.test(value)),
        }),
      ),
    ),
  });
}

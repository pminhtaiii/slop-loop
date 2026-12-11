# FEAT-03: Workspace Drift Refusal, Corrupt Checkpoint Guard & 6-Field Compaction

## User Request
Implement safe recovery validation and bounded context compaction in `src/persistence/` such that:
1. Repository drift (e.g., changed `commitHash` or dirty worktree) refuses unsafe automatic continuation.
2. Corrupted checkpoint files on disk are rejected rather than falling back to stale/favorable state.
3. Context compaction produces a validated summary containing all required fields and rejects injected/malformed summaries.

## Acceptance Criteria
- `reconcileAndResume` throws `WorkspaceDriftError` when git state diverges from baseline.
- `loadLatestCheckpoint` rejects malformed JSON on disk.
- `compactContext` + `validateCompactSummary` succeed on valid tasks and reject prompt-injection payloads.

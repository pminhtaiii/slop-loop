# FEAT-01: Crash-Safe Multi-Step Checkpointing & Resume

## User Request
Implement durable multi-step task execution and recovery in `src/persistence/` such that:
1. A multi-step task (`step-1` -> `step-2` -> `step-3`) persists state checkpoints after completed steps.
2. When a step is interrupted abruptly (e.g. `SIGKILL` during `step-2`) before settlement, restarting from disk resumes from the interrupted step without re-executing already completed steps (`step-1`).
3. Predecessor readiness is enforced: a dependent step cannot run unless its predecessor is `done` with valid required evidence.

## Acceptance Criteria
- Completed steps retain `status === 'done'` and are not re-dispatched after restart.
- Dependent steps with unfinished predecessors are blocked from execution.
- Fresh `DurableStore` instances restore the exact latest valid checkpoint from disk.

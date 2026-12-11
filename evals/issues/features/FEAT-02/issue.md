# FEAT-02: Deliberate Task Pause/Resume & Cumulative Budget Retention

## User Request
Implement deliberate task pause/resume and cumulative budget accounting in `src/persistence/` such that:
1. Calling `pauseTask` records a durable pause hold and prevents automatic resumption until `resumeTask` is explicitly called.
2. Budget reservations and consumption survive process/store restarts without resetting on new runs or exceeding configured task limits.
3. Pending reservations are settled atomically without losing prior consumption.

## Acceptance Criteria
- Deliberate pause blocks `reconcileAndResume` from auto-resuming to `running`.
- Explicit `resumeTask` with matching revision clears the deliberate pause.
- Cumulative budget reservations and settlements are preserved and over-budget reservations are refused.

# Coordinate independent coding assignments within one Studio repair

For [Phase 6](https://github.com/pminhtaiii/slop-loop/issues/647), extract the Investigator incrementally. Generate the developer's fix proposal and internal execution plan together. This keeps the diagnosis and assignments consistent while allowing scheduling revisions within the approved fix. Retain [existing material replan rules](0004-uc03-adaptive-workflow-and-replan-limit.md).

## Consequences

Follow contributor checkout ownership semantics. Independent assignments can edit separate copies of the same file. Disjoint files can still require ordering when one consumes a new interface. Up to two coders work at once. A dedicated merger integrates submissions serially and verifies the combined behavior before releasing dependents. Keep that intermediate tip private and preserve the visible integration branch for local delivery.

Show the compact activity line selected in prototype A. Commentary may describe work but cannot establish evidence, authorize an effect or change workflow state. The [planning record](../../specs/034-studio-parallel-repair/contracts/decisions.md) governs release.

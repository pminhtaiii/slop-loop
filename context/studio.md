# Coding Agent Studio

Studio accepts an explicit repair backend through `workspace-ui --live --host <host.json>` or `--live --target <console-url>`. The host path reuses existing admission and console assembly. Live UC-01/UC-06 auxiliary routes and the UC-02 route remain separate. Without a repair backend, experiment and decision routes refuse with `REAL_REPAIR_HOST_REQUIRED` before provider or execution effects. Studio does not supply approval-success stubs or a plan-only repair graph.

The composer supplies explicit canonical bug fields. Approval controls read the owner's presentation and submit its exact digest and request version. Reject records only rejection; subsequent resume or revise is explicit and subject to the host's existing capability. Milestones drive progress in order: a later patch clears displayed Verify/Review completion from an earlier patch.

Browser and UI-proxy reload can read the same backend's pending request or its authoritative no-pending control snapshot. Full backend experiment/session recovery remains unsupported because those mappings are process-local. Durable owner holds cannot be released or recreated from browser history. The default real host also refuses revise unless its owner supplies the required capability.

Focused tests in `tests/runtime/unit/workspace-ui-approval.test.ts` and `workspace-ui-approval-host.test.ts` exercise controlled DOM/HTTP boundaries. Host tests use the actual ApprovalService and DurableApprovalStore with controlled context and execution, including proxy reopen, stale decisions and immutable persisted decisions. These checks do not establish full backend restart or generalized model quality. See [evaluation](architecture-evaluation.md) for host and evidence boundaries.

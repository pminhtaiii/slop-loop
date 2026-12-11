# UC-05 shared evaluation

`registerUC05Evaluation` registers the existing C01–C24 acceptance inventory as
104 namespaced vector cases in `eval/shared.ts`. It reuses the canonical UC-05
fixtures and grading rules; expected outcomes and counters remain with the host
grader rather than entering the adapter payload.

Use the registration alongside other use-case registrations in a shared
`scope: 'project'` request. Inspect each group's hard gate and completeness as
well as the aggregate verdict. UC-05 measures approval/control conformance, so
model-quality accuracy is not applicable.

Without an adapter, selected cases report `not-run`. A host-supplied adapter is
responsible for executing the selected scenario and returning measured facts.
The registration does not execute Docker, obtain human consent, read credentials,
or load a historical passing report automatically.

The original `real`/`restart` evidence requirement remains explicit on each vector.
Shared `contract` and `mock-behavior` runs are controlled conformance evidence;
they do not establish real execution or process restart acceptance. Real-tier
runs must use the shared v2 admission boundary and a real adapter. Admission is
a prerequisite, not proof that an adapter actually exercised the system.

Run focused registration checks from the repository root:

```powershell
node --test tests/runtime/uc05/evaluation.test.ts tests/runtime/uc05/evaluation-v2.test.ts
node node_modules/typescript/bin/tsc
node --test dist/tests/runtime/uc05/evaluation.test.js dist/tests/runtime/uc05/evaluation-v2.test.js
```

The existing Docker/WSL acceptance entry point remains
`tests/runtime/approvals/full-integration.ts --out <report.json>`. Its two-run
104-vector acceptance is separate from the shared adapter's conformance checks.

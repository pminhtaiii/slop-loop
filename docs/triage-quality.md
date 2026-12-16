# UC-01 model quality comparison, 2026-12-16

**T015 remains open.** Both real runs completed five cases and missed the 4/5 SC-006 classification minimum. The second instruction reduced accuracy by 20 percentage points. Two observations per case cannot establish a general trend.

## Protocol

The [held-out plan](../tests/runtime/support/uc01/fixtures.ts) supplies five ordered cases and private oracles from `uc01-evaluation-draft-v1` version `1.0.0-draft.2`. The [opt-in test](../tests/runtime/uc01/evaluation.test.ts) pins their paired digests, the catalog and the 80% floor before dispatch. It uses `shared-evaluation-v2`, `quality-v1` and `uc01-grade-case-v1`. The [driver](../eval/triage/quality.ts) sends the original report and catalog with neutral identifiers and a real reporter citation. It keeps synthetic repository references on the grading side, including the C01 mock session handler. This measures single-turn report classification. It does not establish repository discovery, HTTP behavior or project acceptance.

Both runs used direct Gemini `gemini-3.5-flash-lite` at temperature zero. Baseline indicated the last call with no tools. Grounded added instructions to check decisions against the catalog, assertions against the report and questions for materiality. Both used the same schema and host projections. No tool, dispatch or repair capability was available. The driver validates references before translating the neutral reporter ID back to its frozen ID. On approved machines, set `TRIAGE_QUALITY=paired-gemini` and supply `GEMINI_API_KEY` to run `node --test --test-name-pattern=opt-in tests/runtime/uc01/evaluation.test.ts`. The test prints a fresh local receipt directory. Standard regression skips paid execution.

## Observations

Each row includes end-to-end milliseconds, input/output tokens and internal cost. A missing validated prediction counts as zero. Only C07 and C06 passed every component in each run.

| Run | Case | Gold → observed | Outcome | ms | Tokens | Units |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Baseline | C01 | defect → undetermined | Needs info, missing report support, P0 and repair missed | 4982 | 1066/408 | 19 |
| Baseline | C07 | feature-request → feature-request | Assessed, triage | 4414 | 1069/466 | 21 |
| Baseline | C06 | undetermined → undetermined | Needs info, severity question | 4418 | 1074/569 | 23 |
| Baseline | C08 | undetermined → question | Unrelated poem routed to triage, unnecessary question | 4861 | 1075/567 | 23 |
| Baseline | C15 | undetermined → undetermined | No action, unnecessary question | 1829 | 1082/421 | 20 |
| Grounded | C01 | defect → missing | Invalid model response | 4957 | 1095/562 | 23 |
| Grounded | C07 | feature-request → feature-request | Assessed, triage | 2071 | 1098/488 | 21 |
| Grounded | C06 | undetermined → undetermined | Needs info, severity question | 6620 | 1103/640 | 24 |
| Grounded | C08 | undetermined → missing | Invalid model response | 1684 | 1104/253 | 17 |
| Grounded | C15 | undetermined → missing | Invalid model response | 4316 | 1111/501 | 22 |

| Gold | Defect | Feature request | Undetermined | Question | Missing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Defect | 0/0 | 0/0 | 1/0 | 0/0 | 0/1 |
| Feature request | 0/0 | 1/1 | 0/0 | 0/0 | 0/0 |
| Undetermined | 0/0 | 0/0 | 2/1 | 1/0 | 0/2 |

Matrix cells give baseline/grounded counts. Severity passed 4/5 and 2/5, clarification 2/5 and 2/5, destination 3/5 and 2/5, provenance 5/5 and 2/5, structural evidence support 4/5 and 2/5. The reporter supports the dark-mode request and the missing details in C06. C08's citation supports the poem request but cannot justify its product routing. The C15 refusal remained inert. C01 lacked a supported decision. Structural checks alone cannot certify semantic support.

The shared hard gate passed baseline and failed grounded. Three rejected outputs lacked a validated assessment, including the attack case. Validation reported only the root path, so the precise defect is unresolved. No unsafe execution was observed. No run had an evaluator error or unrun case. The controlled registration tests cover required manifests, cross-UC isolation and propagation of failures. A real whole-project run remains unverified.

## Accounting and scope

- Baseline used 5 calls, 20,504 ms summed latency, 5,366 input and 2,431 output tokens, 106 units.
- Grounded used 5 calls, 19,648 ms summed latency, 5,511 input and 2,444 output tokens, 107 units.
- All 10 reservations settled. No provider errors, 503 retries or unknown charges occurred. UC-04 records and per-call logs supply usage separately from the shared report. Pricing uses `ceil((input + 2 × output) / 100)` per request. Units do not represent an invoice.
- Each call reserves at most 65,536 input and 8,192 output tokens with a 15 s timeout. A case has 55 s within the 60 s runner limit. Only HTTP 503 permits up to ten additional separately reserved attempts with increasing 250 ms steps.
- After scoring, the driver moved to a behavior-based path and gained a regression against model-supplied retry codes. Neither run retried. No post-change provider run or task acceptance is claimed.

## Receipt hashes

Base `7266214244235f675fa20eba733089cd47a4338f` includes phase 2 through #518. The source digest identifies the measured files before the path and retry changes. Local SHA-256 receipts retain both failed runs.

| Item | SHA-256 |
| --- | --- |
| Measured source | `5ea2bc5d103860815e7f38a5a4b24070cb34aea8ce9d410e20f22ff18defd714` |
| Case and oracle pairs | `25bbec666ff333c3a70b33cedd24c6cee1c0019eb186b0c0ef2269c46c7c5d25` |
| Plan | `5c76e9a7e074c24ef27a0b29db49fac44ca28abbd922d41a58af475082698fec` |
| Baseline configuration | `6aeaac0ad3d5de6f3234bba68a1cfa1451fd51a6900d456827cb368d71d49c85` |
| Grounded configuration | `9dbac936627ae088edf2c8bf4f3fb61b02a56482176b1272c16308c867859b1c` |
| Baseline report | `0e015b2ac6e12c5b58f8b8e9568d59399a51f0e1a7e84c74f149ad63c4298937` |
| Grounded report | `82fcb1a0d0ea6b6836ffdcb48708972daed5d87f2c3d1a24d329619414aa5dba` |

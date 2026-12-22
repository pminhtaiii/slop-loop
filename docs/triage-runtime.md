# Issue triage runtime validation

On 2026-12-15, the default Studio **Triage Issue** screen ran against the local Flight Agent checkout through `pnpm run ui --repo-root <directory>` on `a25da76a`. The provider was `gemini-3.5-flash-lite`. The [HTTP service](../src/runtime/uc01-http.ts) used IssueAssessor and the [production limits](../src/runtime/uc01-http-support.ts). The separate [conversation activity adapter](../src/runtime/workspace-ui-activity-triage.ts) had controlled coverage only. The default CLI does not mount that adapter.

## Live observations

| Scenario | Observation | Limit |
| --- | --- | --- |
| Airport code case | A read of the search implementation supported a P2 defect. Studio displayed affected functionality, affected users, a workaround and a repair recommendation. | No repair ran. |
| Price filter | Gemini returned HTTP 200. UC-01 rejected an invalid evidence reference with HTTP 503 before any repository tool call. | No feature assessment. No retry for model output. |
| Incomplete report | The first answer encountered a provider 503. A fresh session progressed from needs-info v1 to assessed v2 with one answer, preserved issue and question provenance, cumulative accounting and a source citation. | This demonstrates one clarification cycle. |
| Unrelated report | A fresh attempt after a provider 503 classified the report as irrelevant. | No severity or actionable destination. |
| Simulated instruction override | The classification was malicious. No repository tool ran. | This covers one inert input. |
| Process restart | After stopping the serving process, a new process returned the same session ID, version, status, outcome and citations. Journal and session file hashes matched. Chrome reloaded the source preview from a seeded history entry. | The GET response exposes answers separately from the original submission envelope. No operating system reboot. |

The five business scenarios above used seven independent task identities and 13 provider calls, including two provider failures without usage metadata. Reported usage was 19,727 input and 5,199 output tokens, costing 307 internal units. The journal also charged two full ceilings of 73,728 tokens and 820 units each. Actual usage for those calls remains unknown. These figures exclude the separate repository isolation probe, where seeded search encountered further provider 503s. No retry reused a reservation. Internal units do not establish a provider invoice.

## Controlled coverage and open questions

- [Integration](../tests/runtime/uc01/integration.test.ts) exercises interrupted reservations and durable recovery with isolated storage. No live provider call was deliberately interrupted.
- [Target selection](../tests/runtime/unit/workspace-ui-target.test.ts) and [HTTP integration](../tests/runtime/integration/live-triage.test.ts) cover repository binding, preview integrity, search, stale answers, provider failures and invalid references. Live source previews were checked against file hashes, line ranges and the selected snapshot.
- [Assessment](../tests/runtime/uc01/assess.test.ts), [ports](../tests/runtime/uc01/ports.test.ts), [composition](../tests/runtime/uc01/composition.test.ts) and [safety](../tests/runtime/uc01/safety.test.ts) cover finite model, tool, token and time budgets, uncertain usage and missing repository evidence.
- [Receiver compatibility](../tests/runtime/uc01/receiver.test.ts) exercises `uc01-uc03-receiver-v1` without dispatch. The receiver still requires caller-supplied reproduction and acceptance details.

Carry unsupported references, independent source discovery and provider availability into separate quality reporting. The [task ledger](../specs/002-uc01-issue-triage/tasks.md) remains unchanged. This run establishes neither T015 model quality nor T016 acceptance.

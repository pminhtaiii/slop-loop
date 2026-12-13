
## T043 controlled verification and trace

The 2026-12-13 amendment follows the accepted T041 version. The user retains the live CLI trial and merge decision. No new quality measurement is claimed.

### Reproduction

The same two-turn controlled host ran against the unmodified source at 5e204da2 and the T043 implementation. The test fixture decodes the actual outbound messages body at fetch and records query input at the embedding port. Only synthetic fields appear below. Keys, source text, IDs and other envelope fields are omitted.

| Stage | Original | T043 |
| --- | --- | --- |
| First question field | Original task goal followed by Explain recover, then Current user turn followed by Explain recover | Explain recover |
| Second question field | Original task goal followed by Explain recover, then Current user turn followed by Explain architecture | Explain architecture |
| Second history | user Explain architecture | user Explain recover, assistant answered recover returns ready. |
| Second embedding | Explain architecture followed by a newline and Explain recover | Explain architecture |
| Second visible paths | helper.py, recovery.py | helper.py, recovery.py |
| Cumulative controlled model usage | 2 calls, 200 tokens | 4 calls, 400 tokens |

Sanitized outbound projections for the second turn follow in dispatch order.

~~~json
[
  {"question":"Original task goal:\nExplain recover\nCurrent user turn:\nExplain architecture","conversation":[{"role":"user","text":"Explain architecture"}]},
  {"phase":"rewrite","question":"Explain architecture","conversation":[{"role":"user","text":"Explain recover"},{"role":"assistant","outcome":"answered","text":"recover returns ready."}]},
  {"question":"Explain architecture","conversation":[{"role":"user","text":"Explain recover"},{"role":"assistant","outcome":"answered","text":"recover returns ready."}],"evidence":{"spans":[{"path":"helper.py"},{"path":"recovery.py"}]}}
]
~~~

The first object is the old request. The other two are the new decision and answer requests. Unchanged decisions omit resolvedQuery. In the Vietnamese fixture, the model double resolves “Hàm đó nhận tham số nào?” to “Hàm recover nhận tham số nào?”. The latter becomes the retrieval input and advisory resolvedQuery. The former remains the sole answer request. An ambiguous turn dispatches only the rewrite request.

The old continuation inserted the current user row before dispatch and excluded assistant prose. The graph assembled goal labels even on the first turn and appended the goal to semantic discovery. It reread prior coordinates after fresh hits. The compiler fitted the newest spans first. Identical hits could be deduplicated, so a repeat path alone does not establish carryover. The supplemental process.py test isolates the difference. Its previously read span now stays absent until an explicit current read. The long.py continuation hint remains visible even with prior coordinates. Historical IDs never supply authority.

### Verification and limits

The source selection uses node --test over tests/runtime files matching *question*.test.ts. The focused emitted run follows pnpm build and covers ask-cli, provider-gemini, conversation, host, runtime, merger, contract/questions and unit/question-session. The controlled Gemini test compares every countTokens generateContentRequest (minus the model route) with the actual generation body. Rewrite, read and answer settle 950 input and 70 output tokens. Simulated 503 retains a hold and cannot retry. Tests also exercise refused output, deadline, cancellation, exhausted calls, compacted pairs, malformed checkpoints, legacy recovery, rebind, repository isolation, provenance and citation ranges.

The lifecycle accounting check distinguishes old single-call observations from T043 by controlled rewrite counters. It checks both dispatches and their exact combined billable total. The historical behavior grader still cannot infer directional totals from terminal usage alone. All 36 controlled behavior cases now involve multiple calls and retain unknown directional usage under that grader. Separate ledger assertions check totals and zero outstanding reservations. This does not revise the three historical incomplete usage dimensions, the frozen experiment, model quality or user acceptance.

The host may prepare the snapshot and synchronize its index before intent resolution. No question ranking, query embedding or answer generation follows early clarification. Optional history can fall out of context. Structural validation and lexical anchors cannot prove equivalent meaning or truthful historical prose. An unavailable referent may require restatement. Additional latency and faster consumption of the existing task allowance are expected. Topic bias, answer quality and actual token savings require the user's targeted live trial.

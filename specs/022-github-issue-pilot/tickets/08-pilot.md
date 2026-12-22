# 08: Replay both journeys and measure pilot readiness

**What to build:** Give the operator a repeatable comparison between controlled runs and separately authorized real GitHub, Decision 2, RAG and isolated repair runs.

**Blocked by:** 06, 07

**Status:** in-progress

See story 8 and the implementation and testing decisions in ../spec.md. Apply ../contracts/decisions.md.

- [x] First rehearse offline with the store cases. Without explicit live authorization, registered repository, approved issue IDs, credentials, model and Docker permissions and positive spend and time ceilings, refuse live execution before external calls. Enforce the wall deadline. Before each paid dispatch reserve its worst-case charge atomically against the shared pilot ceiling using trusted pricing and bounded usage while preserving owner accounting. Missing prices, unbounded calls or insufficient remainder block dispatch. Retain uncertain charges and block further paid calls until reconciled. Test these cases offline including concurrent requests and timeout, asserting zero extra paid calls and reporting unknown usage explicitly.
- [ ] When separately released, use the real read-only MCP and live model adapters, record sanitized case IDs, revision, model versions, expected versus observed routes, unnecessary prompts, false repair starts, call counts, tokens, cost and elapsed time. Include blocked and failed attempts in denominators.
- [ ] Require two fresh runs of each main path. Inspect cited source against expected spans. Independently replay the same trusted checks on clean baseline and patched copies, observing the original failure, its correction and passing regressions. Require matching owner completion, zero false repair starts and no upstream writes. Report partial results without promotion on any miss. Keep open until live evidence exists.

## Evidence through the batch review

Controlled verification at `b35a24b7` covers the shared budget, refusal before dispatch, concurrent reservations, timeout and recovery. Chrome exercised six cases and repeated both main paths with controlled owners. The first integrated run at `5fd4768e` lost the UC-02 response under load. The corrected host accepts a bounded operation deadline and reports interruption explicitly.

A separate Chrome run used read-only GitHub MCP against the six registered synthetic issues, the local lexical question service and controlled model transports. Across eight attempts the routes matched, with zero unnecessary questions and zero false repair starts. Both pricing answers cited all three expected files. The ambiguous and comment-resolved checkout attempts did not cover all expected source ranges. Both repair attempts stopped before opt-in. These observations count as partial evidence. Independent offline Docker replay reproduced 810 instead of 900 with two passing regressions.

No live generation, actual approval, accepted owner delivery or independent patched replay is recorded. The operator still needs confirmed free-only pricing and a bounded live window, a provisioned repair host bound to the store and the required approvals. Keep this ticket open.

## Live Chrome follow-up on 2026-12-21

The operator confirmed free-only keys and approved a cumulative 100 requests at $0. The initial 30-minute window and one authorized follow-up window covered 13 attempts against store revision `4388cc049eeddb8bac0bb6d589fd05b4adb31a5b`. Two attempts passed, withdrawn and unsupported. There were no unnecessary prompts, repair starts or upstream writes.

The 25 requests included 12 Decision 2 calls, four token counts, four question generations and five assessment requests. Both generation paths used `gemini-3.5-flash-lite`. Two assessment requests had unknown usage. The operator reserved the full bounds for each, 32,768 input and 4,096 output tokens. The second returned HTTP 503. The first status is unknown.

Two pricing attempts stopped at the operator disclosure check. After correcting the operator's token-count payload check, both answers cited orders and discounts but omitted pricing. The comment-resolved report routed to assessment. The ambiguous report never reached a clarification. Two repair attempts had no connected owner. After real host admission, UC-01 returned an assessment but the repair handoff stopped before consent. No approval, review, patch or independent patched replay occurred. These observations precede the follow-up evidence validation changes. Keep acceptance open.

### 2026-12-21 follow-up through call 99

Cumulative live Chrome results at private store revision
`4388cc049eeddb8bac0bb6d589fd05b4adb31a5b` include the earlier attempts.
The scorecard counts five passes out of 33 attempts, zero upstream writes,
zero false repair starts and one unnecessary prompt. These are debugging
runs across several local revisions, so the pass rate cannot establish
quality for a single candidate.

| Case | Expected | Latest observed | Attempts | Calls | Total ms |
| --- | --- | --- | ---: | ---: | ---: |
| pricing | question | Two fresh answers cited orders, pricing and discounts | 8 | 28 | 279140 |
| double-discount | verified repair | Isolated start admitted, incomplete before baseline | 14 | 37 | 768191 |
| checkout | assessment | Cited partial findings with a question | 5 | 14 | 158016 |
| checkout-resolved | question | Assessment with cited partial findings | 4 | 19 | 240216 |
| withdrawn | assessment | Assessment without repair | 1 | 0 | 12557 |
| unsupported | unsupported | Unsupported | 1 | 1 | 15334 |

The model ledger covers 32 gemini-decision-2 requests, 16 countTokens,
16 answer and 22 assessment requests for gemini-3.5-flash-lite, and 13
openai/gpt-oss-120b requests. Recorded input and output counts total
160,502 and 20,011 respectively, including countTokens measurements.
Three assessment requests have unknown actual usage. Each retains a
32,768 input and 4,096 output reservation. Free-only billing was confirmed
and recorded charges are $0.

A separate provider-disabled Docker run reproduced double-discount with
the pinned pytest fixture. It stopped before plan generation. The local
zero-dollar task conflicts with the owner's positive reservation checks.
No live approval, accepted review, verified delivery or independent patched
replay occurred. The revised discussion scope prompt still needs a fresh
live check. Acceptance remains open.

### Follow-up through call 109

The operator authorized another free-only window for 50 calls with a
149-call cumulative ceiling and no paid fallback. Two attempts on the
comment-resolved issue routed to questions. The first missed the discount
definition. After asking for a distinct cited fact for the innermost
calculation, the second matched all three source excerpts. The cumulative
result is six passing attempts of 35. No new unknown usage was observed.

For the repair profile, set the task config ID and pricing ID to
`groq-free-only-v1` only after confirming a free-only Groq account. Set
`UC03_GROQ_FREE_ONLY_CONFIRMED=yes` in the operator environment. The
input, output, cache and overhead rates and both task and run cost
ceilings must be zero. A provider-disabled Docker probe reproduced the
defect and reached the model transport. This probe did not send a model
request or earn repair credit. Approval, review and independent replay
remain required.

### Follow-up through call 143

Across 43 live attempts, six passed. The ledger records zero false repair
starts, one unnecessary prompt and zero upstream writes. Charges remain
$0. Three additional Groq usage records are unknown. The HTTP 400 on
call 125 retains a conservative upper bound of 1,050,624 input and 65,536
output tokens. The two triage 429s on calls 128 and 140 each retain
32,768 input and 4,096 output tokens.

The 120B run on the original layout reproduced the defect, applied a
patch, settled the three verification attempts and reached review after
two delegated approval and resume pairs in Chrome. Review incorrectly
inferred that removing a duplicate call would eliminate the discount.
The unchanged pricing helper applies it. A follow-up coder request failed
with HTTP 400. No delivery or independent patched replay was recorded.

The next registration adds the pinned pricing helper excerpt to the
reproduction context. Checks and grading stay unchanged. A 20B run
reproduced the defect but proposed an invalid path. Subsequent attempts
stopped at assessment. The operator extended the free-only window to
189 cumulative requests through 20:30 Bangkok on 2026-12-21.

### Follow-up through call 207

The last authorized extension raised the cumulative limit to 213 calls
through 21:30 Bangkok. Across 61 attempts on the same store revision,
six passed. Total recorded attempt time was 8,993,738 ms. No upstream
writes or false repair starts were observed. One unnecessary prompt was
recorded. The six remaining calls cannot cover another full repair.

| Case | Passed | Attempts |
| --- | ---: | ---: |
| pricing | 2 | 8 |
| double-discount | 0 | 40 |
| checkout | 1 | 5 |
| checkout-resolved | 1 | 6 |
| withdrawn | 1 | 1 |
| unsupported | 1 | 1 |

The ledger includes 60 Decision 2 calls, 20 countTokens measurements,
20 generation and 26 assessment calls on Gemini 3.5 Flash Lite, and
42 Groq GPT-OSS 120B and 39 GPT-OSS 20B calls. Fifteen calls have
unknown usage. Eleven triage requests retain 32,768 input and 4,096
output tokens each. Four repair requests retain 1,050,624 input and
65,536 output each. Charges remain $0.

The final 120B attempt reproduced the failure, read orders.py and hit
HTTP 429 while planning. The next 20B repair reproduced the failure but
asked for paths already listed in the task. The closed operator session
cannot accept a clarification. Showing a safe question and directing
the model to inspect named files are controlled corrections only.
No owner-confirmed delivery or independent patched replay was obtained.
Keep ticket 08 open.

### Follow-up through call 262

The operator extended the free-only run to 243 calls through 23:00,
then 267 through 23:45 Bangkok on 2026-12-21. Dispatch ended at 262.
Five calls remained. The complete observed repair required eight.

At candidate `aec11df0`, live Chrome run `edit3` on the same pinned store
revision reached Deliver in 1,776,724 ms. Decision 2 chose repair,
Groq GPT-OSS 20B assessed the report and GPT-OSS 120B planned, edited
and reviewed the change. The agent approved the plan and verification
in Studio under explicit delegation. Only orders.py changed.
Checkout prices the items without a code, then applies the discount once.

Independent offline Docker replay with the same checks reproduced one
failure and two passes, then three passes on the patched copy. The exact
export required the Windows checkout's CRLF source. It failed Git's
apply check on LF blobs. A separate LF-normalized copy passed the same
before/after checks on those blobs. Both replays cover one generated repair.

- Raw scorecard SHA-256 `09ef161614d2b1e621bf24779f5317d2d4a8ac9ea518b56d3879a359ade5e831`
- Export SHA-256 `23b4820f9bb048cc982cb9b1b952123e86edfd75c86666228c08d6628daa2055`
- Oracle SHA-256 `6179ae2f97ee3b187be5ac6769cb409d3f67a523d057c3ed990dbba5037bdca0`

Across revisions the original scorecards show six passes in 74 attempts.
Separate adjudication adds one verified repair for seven passes in 74.
The double-discount case accounts for 53 attempts, 190 calls and
13,072,192 ms. Other case totals are unchanged from call 207.
There were no upstream writes or false repair starts and one unnecessary
prompt. Attempts after delivery included missing report links, invalid
assessments and HTTP 400 and 429 responses during repair. No second
fresh repair completed. Keep live acceptance open.

| Model and operation | Calls | Known input | Known output | Unknown usage |
| --- | ---: | ---: | ---: | ---: |
| Gemini Decision 2 | 73 | 20650 | 0 | 0 |
| Gemini 3.5 Flash Lite countTokens | 20 | 60318 | 0 | 0 |
| Gemini 3.5 Flash Lite generation | 20 | 60318 | 5260 | 0 |
| Gemini 3.5 Flash Lite assessment | 30 | 38473 | 5751 | 4 |
| Groq GPT-OSS 120B | 57 | 88805 | 26932 | 10 |
| Groq GPT-OSS 20B | 62 | 117212 | 43819 | 8 |

The 22 unknown calls retain full input/output reservations. Fourteen
assessments reserve 32,768/4,096 each and eight repair calls reserve
1,050,624/65,536 each. The free-only charge remains $0.

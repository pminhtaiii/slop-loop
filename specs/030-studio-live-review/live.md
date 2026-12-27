# Live Chrome exercise on 2026-12-27

At `e208b605d1f48e3642db88a4e09c8469e06c15e8`, the coordinator opened the ordinary live Studio server in visible Chrome on `/conversation/thread`. The trusted picker selected a disposable Git project with pricing.py, test_pricing.py and README.md. The original implementation subtracted a percentage as a fixed number of cents. The baseline returned 990 instead of 900 for a 10 percent discount on 1,000 cents.

Chrome discovered pytest and started an isolated repair. The coder proposed integer arithmetic equivalent to multiplying cents by the remaining percentage and rounding down. The saved private checkpoint passed one isolated pytest test with four assertions. Both diff reviews passed. Chrome displayed “Approval needed for this commit.” The operator stopped there. HEAD, index, working file hashes and clean status matched their initial values. No sample repair was committed or pushed.

Groq served openai/gpt-oss-120b for all three requests. Each returned HTTP 200 with finish reason stop.

| Request | Prompt tokens | Completion tokens |
| --- | ---: | ---: |
| Coder | 375 | 140 |
| Standards | 2978 | 40 |
| Spec | 2961 | 39 |

Three of twelve permitted calls were used without retry or fallback. This single example covers initial review through approval. Neither reviewer found a blocker, so it provides no live evidence of corrections, restart recovery or general review quality.

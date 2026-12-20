# 02: Stream compatible Groq repair turns through Studio

**What to build:** Stories 2, 3 and 4 in spec.md. Use the first ticket's opt-in host path and safe preview contract with the admitted Groq models. Follow contracts/decisions.md.

**Blocked by:** 01

**Status:** pending-dependencies

- [ ] Verify supported Groq calls preserve strict proposal format and ordinary validation, with one usage settlement even when the final frame duplicates usage in provider metadata.
- [ ] Exercise split text and single-chunk delivery, no raw reasoning or patch leakage, interrupted responses and no post-dispatch fallback call.
- [ ] Confirm progressive display and settlement through Studio on controlled split frames and retain Gemini regression coverage.
- [ ] Document Groq activation and buffering. Exercise both providers on isolated Calculator inputs, record actual live observations and separate controlled results.
- [ ] With the live switch enabled, pause controlled provider frames before the first period. Observe “I will” then “I will inspect” in the same provisional browser row before completion for this provider. Legacy controlled mode still emits nothing before the first period.

# Live Studio repair previews

## Problem Statement

Studio shows Docker activity while the repair host still requests completed responses. The controlled preview adapter never activates for a live operator. Groq and Gemini also differ in how they send text and usage.

## Solution

Let the operator enable live progressive public commentary on the existing Studio repair route. Show confirmed runtime activity between generations. Show provisional text as eligible provider fragments arrive, settle it against the validated outcome and preserve the ordinary completed path for unsupported requests.

## User Stories

1. As a Calculator operator using Gemini, I want to see the investigator's public text grow while the response is arriving.
2. As a Groq user, I want the same experience without losing structured output or changing repair decisions.
3. As a reviewer, I need interrupted or unsafe partial output removed and final decisions and usage to remain authoritative.
4. As an operator, I want instructions for enabling the feature and recognizing a provider that returns text in one chunk.

## Implementation Decisions

Extend the [019 contract](../019-studio-token-streaming/spec.md) only for explicitly enabled live specialist calls and progressive prefixes. See [scope](contracts/decisions.md). Select a trusted host flag, default off. Keep the existing controlled switch compatible. Bind only exact pinned endpoints and admitted model, request identity, role, purpose and response format. Use Gemini 3.5 Flash Lite first, then Groq openai/gpt-oss-120b and 20b for compatible turns. Preserve existing unsupported formats, tool calls, nonparticipant workflows, approvals and deterministic final summaries. No post-dispatch retry or narration calls.

Publish only exact nonempty prefixes of the role's existing fixed public phrase sequence from the initial commentary text field. Preserve the 480-unit bound, plain text and existing scope and settlement rules. Never forward arbitrary model text, reasoning, credentials, tool details, patch data or JSON. Retract on divergence. No invented progress, delayed playback, persistence or replay of drafts. A provider may combine the entire text into one delta. Show the genuine delta when possible without promising intermediate text in that case.

Maintain stream bounds, timeout, usage settlement exactly once, finish and identity validation, and ordinary proposal and review validation. Support observed cumulative usage with stable input, nondecreasing counters and final authoritative totals, reject conflicts. Do not change checks, limits or authority.

## Testing Decisions

Use the existing transport contract tests and the Studio browser journey with authenticated activity events. Split valid and invalid fields, test unsupported inputs, cancellation, malformed and interrupted streams, replay and reconnection. Compare the same proposal and usage to completed responses. Confirm distinct progressive snapshots before finish when fragments permit it. Live Calculator checks on both providers use synthetic material, no raw delta logs and no simulated timing. Report actual delivery, including buffering and failures, separately from controlled coverage. Live checks sample delivery and cannot certify universal latency or quality.

## Out of Scope

Free-form thought streaming, new model calls, automatic consent, changes to unrelated workflows or provider rollout by default.

## Further Notes

The default Studio startup still needs an admitted repair backend and a prepared project to hide the manual input fields.

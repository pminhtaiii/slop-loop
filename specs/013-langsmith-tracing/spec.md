# Spec: Optional LangSmith tracing

## Problem Statement

Local telemetry cannot show an earlier process's agent execution tree. Operational checkpoints do not explain model and tool calls. Forwarding arbitrary events would disclose protected content.

## Solution

Add optional metadata-only LangSmith tracing to the evaluation host and UC-03 repair workflow. Preserve local telemetry and expose a private link in the evaluation console.

## User Stories

1. As an operator, I can explicitly enable export or run without LangSmith traffic.
2. As a maintainer, I can distinguish concurrent attempts and inspect actual agent steps.
3. As a developer, I can attribute model usage and tool outcomes to the calling step.
4. As a repository owner, I can run with protected data and an unavailable collector without leaking content or changing repair decisions.
5. As an evaluator, I can navigate to the latest attempt and retrieve synthetic evidence after restart.

## Implementation Decisions

- Require trusted host EVALUATION_LANGSMITH_TRACING=true, nonblank EVALUATION_LANGSMITH_API_KEY and explicit EVALUATION_LANGSMITH_PROJECT (1-64 ASCII letters, digits, underscores or hyphens). Otherwise disable. These host-only settings must never enable automatic SDK tracing. Suppress ambient LangGraph tracing for this workflow even when standard LangSmith or legacy LangChain tracing flags are present. Do not mutate shared process settings per request. Fixed US HTTPS API, no redirects or endpoint overrides. Confine key to transport headers, never browser configuration or child environments. Inject a fake transport for tests.
- Add a narrow optional trace boundary alongside SanitizedTelemetry, not a dump of arbitrary events. Scope by execution, never global current IDs. Generate one UUID root per start or resume execution, distinct child UUIDs with LangSmith trace_id, parent_run_id and dotted_order. Only trace actual operations.
- Allow fixed names/types, generated identifiers, timestamps, bounded outcome categories and observed nonnegative safe integer token counts only. Empty inputs and bounded output summaries. No caller identifiers, paths, prompts, responses, commands, diffs, exception strings, stacks or tool payloads. Preserve state, budgets, approvals, dispatch and retries.
- Best effort outside execution critical path: at most 64 outstanding requests per exporter, two-second request deadline, drop overflow, no retries. Isolate exporter failures only. Partial delivery is possible.
- Resolve a private link for an accepted root from LangSmith, validate fixed US UI origin and matching run identity. Never create public shares. Bind in memory to latest attempt only; ignore stale responses. Keep a valid root link on child failure; omit it on root rejection or failed resolution. A link is not proof of full delivery.

## Testing Decisions

On 2026-12-14 the user approved controlled workflow integration against a simulated backend, evaluation-console end-to-end tests including redaction and outages, and separate synthetic live retrieval after restart. Use Node tests with controlled graph and console journey fixtures, inspect serialized requests and rendered results, compare against tracing off. No live CI traffic. For live acceptance send a synthetic hierarchy to the designated project, retain generated UUID, exit and verify root and children in a fresh process. Missing credentials or retrieval failure leaves live acceptance pending.

## Out of Scope

Other standalone hosts, new agents or providers, private reasoning, durable local trace storage, replay, guaranteed delivery, console link recovery after restart, real repairs and production rollout.

## Further Notes

Authorization: [decisions](contracts/decisions.md). Ticket Status is the implementation ledger.

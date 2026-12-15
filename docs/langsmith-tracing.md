# Optional LangSmith export

`createLangSmithTracer(settings)` wraps an asynchronous host operation.
It runs the operation once and leaves local `SanitizedTelemetry` independent.
The evaluation console host connects it to graph executions.

Export is off unless the trusted host supplies all three settings:

- `EVALUATION_LANGSMITH_TRACING`: exactly `true`.
- `EVALUATION_LANGSMITH_API_KEY`: a nonblank API key (visible ASCII without internal whitespace after trimming).
- `EVALUATION_LANGSMITH_PROJECT`: 1-64 ASCII letters, digits, underscores or hyphens.

Keep these settings out of browser configuration and child environments. Never
copy them to SDK variables. Keep automatic LangSmith and LangChain tracing off:
automatic callbacks could send raw inputs and outputs outside this allowlist.
The exporter does not read SDK flags, change process settings or accept endpoint overrides.

A dedicated Node worker posts to `https://api.smith.langchain.com/runs` without
following redirects. Only the `x-api-key` header carries the key. Each completed
operation sends generated identifiers, fixed name and type, project, timestamps, empty
inputs and bounded outcome and usage summaries. Neither raw results nor exceptions are sent.
Delivery is best effort: the operation does not wait for delivery, failed sends
are dropped without retries and process exit can lose outstanding requests.
An operation result is not evidence of remote storage. The host retains hierarchy scopes and builds only allowlisted metadata before a bounded,
nonwaiting worker handoff. The worker owns HTTP, private lookup, timeout aborts and response
cleanup; it receives an empty environment and no inherited Node arguments. The explicit key
travels in worker data and is used only in request headers. The 64-request cap includes queued
handoffs, and each two-second deadline starts at admission, including worker startup. Expired
or crashed-worker results are ignored. Workers are unreferenced so shutdown does not wait.
No global async hooks, clock deductions or workflow-idle gates are installed: genuine model
and tool elapsed time remains charged. `cleanupNow` is retained as an unused compatibility option.
Offline tests may pass a transport closure as the second argument (on the host, without timing
isolation), or `{ workerUrl }` for a trusted fake installed inside a real worker. Closures are never
serialized. The optional `onAccepted` observer receives only generated ID and fixed span name;
the synthetic sender uses it to report accepted metadata without moving HTTP onto the host.

## Private evaluation traces

Use a designated US LangSmith project. Do not enter credentials in the console, command arguments or evidence. After an accepted root POST, the worker reads `/runs/{id}` once and validates its private `app_path` against the generated root ID.

Load the experiment again after execution. A private link appears only if the latest root was accepted and its private URL resolved. Sign in to LangSmith separately. A link is not evidence of complete delivery: requests can fail, expire or be dropped, and links are in memory only. A continuation starts a new trace. There is no sharing or retry.

## Optional synthetic retention check

Only with explicit live authorization and the above settings, run from the repository root:

```text
node --experimental-strip-types scripts/eval/langsmith-synthetic.mjs send
```

Exit 0 prints four generated UUIDs in root, agent, model, tool order. Retain that line and let the sender exit. In a fresh process, replace the four placeholders in order:

```text
node --experimental-strip-types scripts/eval/langsmith-synthetic.mjs retrieve ROOT AGENT MODEL TOOL
```

Retain the JSON and exit status separately from the send receipt. `retrieved` checks all four run IDs; `project` checks the root's project by ID and name and membership of returned runs; `hierarchy` checks identities, types and ordered ancestry. Only three true results and exit 0 establish this synthetic retrieval. Missing settings, failed sends, incomplete retrieval, or an unavailable project leave live acceptance pending. No repository, model provider or user payload is needed. Offline tests substitute a collector and cannot establish live retention.

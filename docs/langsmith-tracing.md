# Optional LangSmith export

`createLangSmithTracer(settings, transport)` wraps an asynchronous host operation.
It runs the operation once and leaves local `SanitizedTelemetry` independent.
This boundary does not itself connect the evaluation graph or console.

Export is off unless the trusted host supplies all three settings:

- `EVALUATION_LANGSMITH_TRACING`: exactly `true`.
- `EVALUATION_LANGSMITH_API_KEY`: a nonblank API key (visible ASCII without internal whitespace after trimming).
- `EVALUATION_LANGSMITH_PROJECT`: 1–64 ASCII letters, digits, underscores or hyphens.

Keep these settings out of browser configuration and child environments. Never
copy them to SDK variables. Keep automatic LangSmith and LangChain tracing off:
automatic callbacks could send raw inputs and outputs outside this allowlist.
The exporter does not read SDK flags, change process settings or accept endpoint overrides.

The default transport posts to `https://api.smith.langchain.com/runs` without
following redirects. Only the `x-api-key` header carries the key. Each completed
operation sends a generated UUID, fixed name and type, project, timestamps, empty
inputs and a success or failure category. Neither results nor exceptions are sent.
Delivery is best effort: the operation does not wait for delivery, failed sends
are dropped without retries and process exit can lose outstanding requests.
An operation result is not evidence of remote storage. Tests inject a fake transport.

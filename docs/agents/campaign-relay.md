# Durable campaign relay

`node scripts/agents/campaign-relay.mjs start <config.json>` starts a detached local
relay and prints its PID and status path. The launcher exits; the relay continues
until the campaign child exits. This supervises a running process across chat or
watcher loss; it does not restart a campaign after a machine reboot or relay crash.
No real campaign is authorized merely by using this helper.

The configuration is JSON data. Use absolute paths and a new, nonexistent
`relayDir` for each run. Its parent directory must already exist.

```json
{
  "checkout": "C:/campaign-checkout",
  "evidence": "C:/campaign-evidence/run-1",
  "relayDir": "C:/campaign-evidence/relay-1",
  "rulesFile": "C:/campaign-evidence/rules.json",
  "credentialFiles": {
    "PROVIDER_API_KEY": "C:/private/request-secret-file"
  }
}
```

Use the environment variable names required by the campaign profile. Values are
read from the caller's `request_secret` files, trimmed, and passed to the campaign
child through its environment. Do not put credential values in configuration,
rules, paths, or arguments. The relay removes these named environment variables
from its own launch environment and redacts their file values from child output,
including values split across chunks. Redaction covers those exact values, not
arbitrary encodings or other secrets. Keep the configuration and relay directory
private; output includes operator presentation text.

The child defaults to
`dist/tests/runtime/integration/uc03-security-real-run.js --campaign --evidence <evidence>`
in `checkout`. Build that checkout first. The optional `entry` field replaces the
script path for controlled fake-child tests. `heartbeatMs` defaults to 10000 and
must be 25–30000; `pollMs` defaults to 250 and must be 25–1000.

Rules are an array, with `[]` leaving every prompt pending. Each rule has a unique
ID, exact case and presentation fields, an answer, a reason, and the reference to
the user's explicit approval of that rule. No shipped rule authorizes a model plan.
A rule file needs real user approval before use. Record that approval as an
object with non-empty `by`, `at`, and `quote` strings. This is an operator
attestation, not independently verified authorization.

```json
[
  {
    "id": "approved-supplied-fixture",
    "caseId": "C14",
    "prompt": {
      "action": "Apply supplied patch",
      "necessity": "Fix fixture",
      "targets": "fixture.py",
      "consequences": "Local changes",
      "verification": "pending"
    },
    "answer": "approve",
    "reason": "User approved this exact supplied-fixture presentation",
    "userApproval": {
      "by": "Approving user",
      "at": "2026-12-07T10:00:00Z",
      "quote": "I approve this exact supplied-fixture rule"
    }
  }
]
```

Matching uses the complete canonical approval prompt layout from
`src/runtime/real-tier-case-operator.ts`, including field order, with no regular
expressions or executable rule code. Extra lines, changed fields, absent decision
identity, conflicting matches, unknown layouts and feedback prompts stay pending.
Rules match field text across runs; decision IDs, versions and digests are recorded
from each presentation, rather than pinned by the rule. Rules load once at startup.
A conflict retry stays pending for inspection.

Read `relayDir/status.json` from a new session. It records relay PID, child PID,
heartbeat, state (`starting`, `running`, `waiting`, `finished`), current case,
pending prompt text and decision identity/version/digest, answers, child exit code
and termination signal. Every output event and heartbeat replaces the file
atomically. Check PID liveness as well as heartbeat age; a stale status alone
does not prove a process is alive. `campaign.log` streams both output channels.

To answer the current prompt, copy its `promptId` from status:

```powershell
node scripts/agents/campaign-relay.mjs answer C:/campaign-evidence/relay-1/status.json <promptId> reject
```

Approval prompts accept `approve` or `reject`; feedback prompts accept `revise` or
`terminate`. Stale identifiers and competing answer submissions are refused.
The command queues the answer; inspect status to confirm delivery. Answer records
use actor `human` for the answer command and `rule` for automatic matches. Every
automatic decision includes its rule ID and the approval object. The log retains
the `agent-decision` event name for compatibility. The owner's subsequent
acceptance/refusal remains in campaign output; sending an answer does not establish
owner acceptance. Malformed answer JSON is moved to `answer.json.invalid-<timestamp>`;
status records `lastAnswerError: unreadable-answer` and keeps waiting for a corrected
answer. Do not delete or reuse the relay directory.

For `merge-pair`, `--authorized-pr` repeating `--pr` guards against typos. Merge
authority comes from the coordinator's explicit per-PR merge instruction plus
the retained pr-workflow record; the flag itself does not grant authority.

Controlled verification: `node --test tests/agents/campaign-relay.test.mjs`.

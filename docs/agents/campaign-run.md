# Campaign next-run and summarize

Use a dedicated campaign checkout. These commands prepare real execution inputs;
using the helper does not itself authorize a real campaign or any decision rule.
The checkout moves to the supplied commit and remains detached. Run one campaign
at a time per checkout, and do not move or rebuild it until summarization finishes.

```powershell
node scripts/agents/campaign-run.mjs next-run C:/campaign/config.json <commit-sha> t031-r8
node scripts/agents/campaign-run.mjs summarize C:/campaign/config.json t031-r8
```

The configuration uses absolute paths:

```json
{
  "checkout": "C:/campaign-checkout",
  "runsRoot": "C:/campaign/runs",
  "retainedRoot": "C:/campaign/retained",
  "baseProfile": "C:/campaign/base-profile.json",
  "rulesFile": "C:/campaign/rules.json",
  "credentialFiles": {
    "PROVIDER_API_KEY": "C:/private/request-secret-file"
  }
}
```

Keep configuration and evidence private. Credential entries name the environment
variables the base profile requires and the corresponding `request_secret` files.
Never put credential values in paths, configuration, or command arguments. The
helper checks that the files exist without reading them during preflight. The
[relay](campaign-relay.md) reads them only for its campaign child. Summarize passes
the file paths through an isolated scan child's environment; that child reads and
trims the values, supplies them to the scanner through its environment, and
redacts those exact values from scanner output before receipts are written. It
does not redact arbitrary encodings or unrelated secrets.

Next-run accepts a 7–40 digit hexadecimal commit ID and a run name containing
letters, digits, underscores or hyphens, starting with a letter or digit (up to
100 characters). It refuses used run or retained names, missing credential files,
missing checkout/rules/profile inputs, or unavailable Docker before preparation.
It also refuses with `earlier-relay-alive` if an earlier run under `runsRoot` has
a non-finished relay status and a live recorded PID, and with `checkout-dirty` if
`git status --porcelain` in the configured checkout is non-empty. A failed status
command reports `checkout-status-failed`. These checks precede checkout, builds,
run-directory reservation and relay launch.
Docker is checked with `docker info --format '{{.ServerVersion}}'`.

After preflight, it reserves `<runsRoot>/<name>` and runs in the campaign checkout:

1. `git checkout --detach <commit-sha>`
2. `pnpm install --frozen-lockfile --offline`
3. `pnpm run build`
4. `node dist/tests/runtime/integration/uc03-security-real-run.js --prepare-fixtures <runRoot>/fixtures`

It copies the base profile into `<runRoot>/profile.json`, changing only
`campaignId` to the run name, `stateRoot` to `<runRoot>/state`,
`artifacts.retainRoot` to `<runRoot>/artifacts`, and `catalog.path` to
`<runRoot>/fixtures/catalog.json`. It writes `relay-config.json`, sets
`UC03_REAL_TIER_PROFILE` to the derived profile and launches ticket 01's relay.
The returned status path is `<runRoot>/relay/status.json`. Build/preparation
failures stop launch and leave the run name reserved for inspection; use a fresh
name for another attempt.

Summarize requires relay state `finished` and a fresh retained destination. It
copies the complete evidence and relay directories to `<retainedRoot>/<name>`,
including `relay/campaign.log`. `decisions.json` contains the relay status's
`answers` records, preserving their `human` or `rule` actor and any rule approval
attestation. No decision is relabeled during retention.

For every copied `campaign.json`, it runs the compiled security entry with
`--evidence <retained campaign directory>` and records the result in the
`evidence-check.json` array. It then runs
`node dist/src/cli/real-tier-scan.js --dir <retained run directory>` with the run
profile and credential environment, recording `scan.json`. Receipts contain exit
code, signal, stdout and stderr; a spawn failure has a fixed error marker.
`EVIDENCE_INVALID` with exit 2 is retained as an evidence-check result, and the scan
still runs. The CLI returns 2 when any check or scan is nonzero or fails to start.

The printed table and retained `summary.txt` sort case outcomes and non-passing
probe rows, include their reasons, and include poison diagnostics with sorted
object keys. Passing probes are omitted. Existing retained runs are never
overwritten. Partial retention after an IO failure remains available for manual
inspection; the command does not retry or delete evidence.

Controlled verification uses a fake checkout, injected Docker/git/install/build/
fixture/relay/evidence/scan commands, and fake compiled scanner/evidence entries:

```powershell
node --test tests/agents/campaign-run.test.mjs
```

No real campaign, provider, Docker daemon or credential is used by these tests.

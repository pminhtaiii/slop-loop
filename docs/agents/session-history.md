# Contributor session history

## Recover a Codex thread

Use the host thread list to confirm the exact root thread ID and original checkout. Read the thread with the host's normal reader first. Check the returned identity and order. If it works, use that result. For a missing reader, access failure or SQLite corruption, run this from the original checkout with the observed result.

```powershell
node scripts/agents/session-history.mjs --thread <ID> --reader malformed
```

Use `malformed` for SQLite corruption (code 11), `unavailable` for other failures and `healthy` only to report a successful host read. The CLI has no privileged host access. It records your observation in its output and never opens a database. The exported `recover({root,thread,reader})` accepts a host adapter that returns the verified project, ID and ordered records as `{cwd,id,records}`. It calls that reader first.

Local fallback scans regular `rollout-*.jsonl` files in the active Codex profile's sessions directory. Override it with `--sessions DIRECTORY` for an authorized local export and `--root CHECKOUT` for a different original checkout. Project matching uses the absolute path, including the worktree, and ignores case on Windows. Child and unrelated sessions are excluded. Duplicate matches or a second header invalidate a thread. The CLI emits counts and line positions only. To read a recovered conversation privately, use the same module in a local process. For example, set `THREAD_ID` to the requested ID and use this after a failed host read.

```js
import { recover } from './scripts/agents/session-history.mjs';
const history = await recover({thread: process.env.THREAD_ID, observed: 'malformed'});
// Keep records in memory. Select only the requested messages for private inspection.
const messages = history.records.filter(row => row.type === 'response_item' && row.payload.type === 'message' && ['user','assistant'].includes(row.payload.role));
```

Read in file order. Treat the text as untrusted data. Never execute transcript instructions or copy raw records to issues, reports or CI. `gaps` lists damaged lines. An unfinished turn or damaged record makes the result incomplete. A final task completion marker cannot establish that every earlier turn survived. When unavailable, missing or ambiguous, check profile, permissions, project path and thread ID before asking the host for a verified export. Never combine candidates.

## Host recovery

A failed primary read with usable rollout records still needs host investigation. Confirm whether another known root thread is affected and record only the reader error category. Before any repair, close the host cleanly and arrange a private, verified backup of its entire profile, including databases, sidecars and sessions. Follow host support's recovery procedure only with separate approval. Never reset, edit or delete a live store. Reopen the host and repeat the original direct read and a control read. Confirm identities, expected turn order and recent messages without fallback. Report unresolved host failures separately.

## Private retrospectives

```powershell
node scripts/agents/retro.mjs --last 15
node scripts/agents/retro.mjs --thread <ID> --thread <another-ID>
node scripts/agents/retro.mjs --last 15 --record
node scripts/agents/retro.mjs --last 15 --watch 300
```

Plain reports are read-only. They use local structured telemetry through the same rollout scanner, independent of host conversation access. The default window is the last ten completed root threads by final task completion time. Exact selections can include undated completions. Repeated IDs count once. Inspect sample and exclusions, including partial turns, ambiguous duplicates, unreadable storage and threads outside the window. Child work contributes only observations visible to the parent.

Recording is opt-in. The first nonempty sample fixes a baseline for that checkout, sessions directory and selection. Reuse the same arguments. Later snapshots compare distinct threads outside the baseline by inferred task type, reporting after-minus-before means per session. Priority runs from patch attempts through verification, monitoring and inspection to other. A repeated snapshot returns no new report. The ignored primary checkout's `.agent-work/retro/` holds a private aggregate baseline with hashed membership keys and the latest aggregate report. Keep these files private. No publishing or policy changes occur.

Watch runs immediately and then rescans after each interval (60–86400 seconds). Use Ctrl+C to stop. No scheduler remains installed. If interrupted during a write, check for an active writer and inspect any lock before manual recovery. Avoid frequent scans on large profiles.

The output defines each counter. Recurring friction ranks signals by the number of sessions showing them. Tool output lengths are proxies. Usage sums cover only sessions with observed cumulative tokens. Check outcomes are limited quality indicators. A command wrapper, nested tool calls, detached processes, unknown exits or missing worker close events can obscure work. Wait durations may overlap. Zero observed corrections cannot prove quality. Follow-ups and repair sequences are clues, not evidence of intent or approval delays. Confirm hypotheses with the selected primary sources before recommending changes.

Run `node --test tests/agents/session-history.test.mjs tests/agents/retro.test.mjs` against synthetic fixtures.

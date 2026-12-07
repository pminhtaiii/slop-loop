# 01: Durable campaign relay with decision rules and status

**What to build:** a tracked relay runs the UC-03 security campaign entry as a child process:
- it streams the child's output to a log;
- it answers prompts that a decision-rule file covers, recording each answer as an agent decision with the matched rule;
- it leaves unmatched prompts pending;
- it keeps a JSON status file current: process ID, heartbeat, current case, any pending prompt text and decision identifier, answers given, and the exit code.

A new session can read the status file to see whether the run is alive, waiting or finished, and can supply an answer for a pending prompt.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Rule-matched prompts are answered and logged as agent decisions; unmatched prompts wait, with their text in the status file
- [ ] The status file is rewritten atomically on every event, with a heartbeat at least every 30 seconds, and captures the exit code
- [ ] A pending prompt can be answered by a separate command, which works after the original session is gone
- [ ] Credentials reach only the child, through the environment; they never appear in arguments, the log or the status file
- [ ] Tests use a fake campaign child, with no real provider

# 01: Start an isolated repair from a chosen source

**What to build:** Give developers a manual source preview, deterministic defaults and a guarded start.

**Blocked by:** None (can start immediately)

**Status:** done

Part of #645 under #641. See ../spec.md stories 1–3, 5 and ../contracts/decisions.md. Planning only until separately released. Verify through Studio browser and authenticated HTTP with temporary real Git repositories and controlled provider and runner responses. Add independent coverage.

- [x] On a clean feature branch ahead of local main default to main. Explicit current branch omits pending edits. Missing main offers an explicit alternative. No fetch occurs.
- [x] On unfinished work offer exactly the two choices in the spec. Capture staged and unstaged edits to one file, a deletion and an eligible new test when requested. Exclude ignored artifacts. Cancel and reopen without a remembered answer.
- [x] After bound approval create one owned branch and isolated worktree. Inspect source commit and private capture. Preserve developer HEAD, refs, index and files. Document and test host setup permissions including default denial.
- [x] Hold merges, detached or unborn HEAD, unsafe capture, drift, permission loss and collisions. Reconcile interrupted setup once or hold. Failed reproduction on main offers a new choice. Preserve non-Git and question paths.
- [x] Put a tracked excluded artifact in the selected commit. Hold before any setup write without exposing its contents. Contrast an explicitly captured eligible deletion. Verify no missing tracked entry or changed mode is silently accepted.

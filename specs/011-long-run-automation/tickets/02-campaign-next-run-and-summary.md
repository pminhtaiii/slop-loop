# 02: Campaign next-run and summarize commands

**What to build:** one command takes a commit and a run name, then:
- moves the campaign checkout to that commit;
- installs and builds;
- prepares fresh fixtures and a run profile derived from a base profile;
- runs a preflight (Docker running, credential files present but not read, run name unused);
- launches the ticket 01 relay.

A summarize command then:
- copies the run's evidence, decision log and relay log into the retained evidence folder;
- runs the evidence check and the credential-checked leak scan, saving both receipts;
- prints each case's outcome and every non-passing probe with its reason, plus the poison-route diagnostics.

**Blocked by:** 01

**Status:** pending-dependencies

- [ ] Next-run refuses with a named reason when the preflight fails, before any build or launch
- [ ] The profile derivation reproduces what the hand-made T031 profiles did (campaign ID, state root, artifact root, catalog path)
- [ ] Summarize writes the evidence-check and scan receipts and prints a stable table
- [ ] Tests use a fake checkout, fake evidence and injected commands for Docker, build and scan

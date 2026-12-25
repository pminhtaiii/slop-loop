# 02: Show candidate checks without executing project code

**What to build:** Request check discovery for an opened project and see the source and validation status of each candidate.

**Blocked by:** 01

**Status:** pending-dependencies

Cover stories 3, 7 in ../spec.md under ../contracts/decisions.md. Exercise Studio browser and authenticated HTTP with temporary Git fixtures and controlled services.

- [ ] Browser shows unvalidated candidates with source paths. HTTP fixtures exercise CI, project configuration, manifests and documentation, deduplication and precedence from the spec.
- [ ] Conflicting top choices and missing recipes show distinct explanations without setup prompts during exploration. Unsupported shell text, excluded files and malicious instructions cannot create executable recipes or trigger a sentinel. No runner, installs or environment changes.

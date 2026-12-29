# 04: Publish one approved draft PR and link it in Unified Chat

**What to build:** Approve the prepared repair once, push to a fresh branch and receive a confirmed PR link or a truthful partial outcome.

**Blocked by:** 03

**Status:** pending-dependencies

Part of #646 under #641. See ../spec.md stories 9–11 and ../contracts/decisions.md. Planning only until separately released. Add independent Unified Chat browser and authenticated HTTP checks with temporary Git repositories, a local bare remote and controlled GitHub CLI, provider and runner responses.

- [ ] Bind one authenticated decision to the admitted preview from 03. Demonstrate decline, wrong operator, duplicate submit and drift in account, destination, base, candidate or text. Prevent stale writes. Document host permissions and enforce existing sensitive gates.
- [ ] Exercise the full path from bug prompt using supported delivery receipts. Verify exactly one new bare remote head, no other ref changes, one explicit draft request and no implicit fork or push. Race an occupied branch and verify no overwrite. Check branch tip and base before PR creation.
- [ ] Show one evidence-backed summary and open the confirmed HTTPS PR in a new tab with opener isolation. Reject wrong repository, head, base, draft status, invalid URL and model-only success. End without CI polling, merge or conflict resolution.
- [ ] Simulate push rejection, unknown push outcome, successful push followed by PR rejection, and lost PR response. Report confirmed effects, preserve local work and any pushed branch, and show no automatic retry or duplicate creation.

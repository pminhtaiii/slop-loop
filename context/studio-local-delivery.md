# Studio local delivery

With `STUDIO_LOCAL_DELIVERY=1`, [local repair](../specs/032-studio-local-delivery/spec.md) starts on a separate branch. On a clean checkout, an unspecified source means local main. Unfinished work prompts for a choice each time. Use the committed current branch to omit pending edits. Auto evaluates the requested source with intent, scope and completeness while the host inspects Git. Uncertain suggestions require manual confirmation. Approve setup and the reviewed delivery separately. Review shows inherited changes apart from the repair. The branch stays local and the original checkout remains untouched.

For [local delivery](../src/runtime/task-delivery-receipt.ts), recover the authenticated decision and matching receipt before inspecting scratch. Keep the delivered branch and evidence through cleanup. A later continuation requires the unchanged, unoccupied branch, a fresh isolated task, new checks, both reviews and new approval. Hold a missing or moved branch. Never replay an uncertain ref update.

If checkout divergence changes after preview, request a new preview before approving. Reopening shows the divergence recorded at approval and identifies resolved review blockers from prior findings.

Cleanup requires a separate [host grant](tools_permissions.md). Automatic and manual cleanup must respect restored pipeline permissions. A pending PR destination keeps scratch intact. If cleanup stops after removing scratch, retry it before continuing. Studio checks the saved setup against the retirement journal and delivery receipt, then rechecks permission before removing private refs. Set `STUDIO_LOCAL_CLEANUP=1` alongside local delivery to enable it. Inspect the branch before any bulk push, which could publish inherited edits.

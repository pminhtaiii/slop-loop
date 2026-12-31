# Decisions for Studio Unified Chat UX

On 2026-12-31 the user chose Studio A with Segoe UI sidebar and Arial chat. They approved 036-studio-unified-chat-ux and controlled browser verification on the real thread at desktop and mobile sizes. Dynamic model commentary remains separate.

The user asked for a new spec and open tickets, delegating decomposition and origin issue publication after the planning gate. Use stable prefix studio-ux-036. Ticket status describes dependencies only. No implementation, protected test change, provider run, merge or release is authorized. Record the independent planning verdict separately after review.

Before any implementation that conflicts with protected expectations, obtain explicit human permission describing affected files and proposed assertions. At minimum tests/runtime/integration/thread-activity.browser.mjs expects System and assignments in visible text, thread-preview.browser.mjs expects Investigator with Draft, and thread-journey.browser.mjs waits for Investigator. Ticket 03 needs a separately approved transition to checking confirmed roles in expanded details and role-free prose with a visible Draft marker. Preserve ordering, identity, interruption, replay and disclosure safeguards. Recheck related integration and seeded journeys for other assumptions before work. If permission is withheld, hold conflicting delivery and report it. Do not bypass, hide text for tests or weaken coverage. Existing controls, receipts and user authority remain binding.

## Implementation release · 2026-12-31

After planning approval and publication of #743–746 the user authorized implementation of all four tickets at the controlled browser tier. This supersedes the planning-only restriction above and in the ticket introductions. The user separately approved updating the three named browser tests for role-free prose, confirmed roles in expanded details and a visible Draft marker, preserving ordering, identity and replay checks. No other existing test or fixture changes, live provider runs, protected-change sign-off or merge are authorized.

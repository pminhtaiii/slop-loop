# Studio Unified Chat UX

## Problem Statement

A developer following a repair sees internal assignments competing with the answer. A moving status makes it hard to tell what happened between two updates. Switching threads obscures which request is still running.

## Solution

Adopt Studio A at /conversation/thread. Give each working thread a small ring in Recent threads. Present one assistant voice. Keep completed work where it happened and let only the current activity shimmer beneath the newest update.

For example, after the first explanation and two successful tool calls, the next explanation leaves “2 actions completed” between those messages. “Editing file” shimmers below the second while the edit runs. The example illustrates order. All wording and counts follow admitted events.

## User Stories

1. P1. As a developer, I want a compact, legible thread list and distinct conversation typography so I can scan titles and read long answers.
2. P1. As a mobile or keyboard user, I want existing controls, focus and localized text to remain usable at narrow widths.
3. P1. As a developer switching tasks, I want the working indicator beside the correct title so I can tell selection from activity.
4. P1. As an operator, I want uncertain, paused and finished work distinguished from confirmed activity so I can decide whether to return or recover.
5. P1. As a reader, I want one assistant voice across handoffs so I can follow the result without reading a staffing log.
6. P1. As a maintainer, I want to inspect confirmed assignments and distinguish drafts from evidence without losing decisions or warnings.
7. P1. As a developer, I want to expand the actions between updates so I can understand how the answer developed.
8. P1. As a reader, I want a single quiet indication of current work below the latest update without losing my scroll position.
9. P1. As a returning operator, I want accurate history after reconnect, retry and interruption so I never mistake partial evidence for completed work.

## Implementation Decisions

### Surface and appearance

Use the existing authenticated thread, history, composer and admitted activity reader. Preserve the separate local project panel and its existing compact parallel progress, expanded roles, approvals and delivery controls from feature 034. Apply shell styling without changing its workflow. Never synthesize a history row for a task without one. Other routes retain their behavior.

Use Studio A from the local thread-visuals.prototype.html study. The following values define the decision independently of that throwaway file. Keep #1b1c1e canvas, #161719 sidebar, #242629 message surfaces, #ececec foreground and subdued #a6a9af secondary text. At desktop use a 282px sidebar with single-line 14px Segoe UI titles, 16px icon slot, 9px gaps and subtle rounded selection. Keep full accessible names and ellipsize long titles. Use Arial 16px with 1.62 line height for both sides of the conversation, 14px for activity, monospace for code and system sans-serif fallback. Center a fluid column up to 760px with a pinned composer. At 720px and below retain the dismissible sidebar, limited to 90vw. Preserve real controls and available metadata. Exclude fake timestamps, seeded recents, comparison controls and the replay dock.

### Working threads

Derive each ring from that thread’s admitted, outstanding user request or active observed work. Replace the leading thread icon in place with a 13px rotating ring and localized accessible working state. Selection, retained draft, unresolved ID and a pending human decision alone never start it. Show a static equivalent with reduced motion. Waiting for input, confirmed stop, completion, failure, interruption or lost observation clears motion. A detached stream is unknown until confirmed again. Retain a ring for an independently observed outstanding request when switching. Never infer success or cancellation from disconnection or a stop request. Keep existing pending, partial and recovery notices. Reset on project or operator change and discard stale callbacks. No background polling.

### Voice and evidence

Supersede only feature 024’s default visible speaker and assignment rows. Keep confirmed role, objective, handoff order and authorized evidence in keyboard-expandable details, including when no tools ran. Never infer a role. Do not prefix ordinary assistant text with a role, System or a routing message. Retain the localized Draft distinction and existing admission, prefix, identity and teardown checks. A transient preview can update in place. Remove it on disconnect, switch, interruption or settlement. Only accepted durable commentary is retained once. Preserve user text, verified review attribution where required for decisions, citations, stop, failed checks, missing history, approvals, recovery and delivery outside collapsed activity. Keep user-facing text plain and localized. Do not rewrite provider content or expose private reasoning.

### Timeline

Use accepted stream order per thread and activity. A durable assistant update closes the preceding action group. A final answer, human decision boundary or terminal event also closes it. Omit empty counts. Routing, token prefixes, elapsed ticks, repeated frames and status changes never split groups. While working, show one live text line under the latest message using the existing safe operation labels or localized status. A visible draft can sit above it without committing a boundary. Show no ring, dot, disclosure triangle or animated ellipsis on that line. Keep elapsed information available in details. Sweep a soft highlight left to right across stationary letters every 2.1s. Use readable static text with reduced motion or forced colors. Stop on the inactive states above. Keep focus and expansion across updates and follow only at the latest position. Preserve Latest for manual return.

Count only distinct successful tool ends matched to admitted starts in the same activity, confirmed execution segment and invocation with matching operation. Reused invocation numbers after confirmed resume are distinct. Keep concurrent starts ordered. A call crossing a message belongs to the group where it finishes. Show unfinished work only as active or unresolved. Expose failed attempts separately with their warning visible, never as successes. Retain available tool labels, timings and errors in expandable detail even with zero successes. When a group closes, freeze its count with localized singular or plural text. Later results go in later groups. Within the open group keep completed calls inspectable under the active line. If only status exists and there is no detail, use plain text. Details without completed calls use a localized Activity summary.

Resume from the existing contiguous cursor. Deduplicate replay, reject stale or unmatched results, and keep partial history visibly marked on gaps. Label affected totals as observed only and never reconstruct missing calls. Keep prior confirmed groups during same-tab switches. Reload restores only existing recoverable evidence. Do not persist drafts or create new storage, event fields, provider requests or authority.

## Testing Decisions

The user agreed to one browser seam at /conversation/thread on the actual Studio host with controlled events. Use independent Chrome journeys following thread-activity.browser.mjs, thread-preview.browser.mjs, thread-journey.browser.mjs and parallel-activity.browser.mjs under tests/runtime/integration. Drive real controls and controlled success, delay, failure, disconnect and replay. Assert visible order, accessible names, keyboard behavior, request effects and computed presentation at 1280×840 and 390×820 in English and Vietnamese. Inspect stationary text and animation with normal and reduced motion. Retain screenshots for visual review. No test may depend on a particular private DOM structure or the replay clock.

Existing role expectations require the permission process in [decisions](contracts/decisions.md). New coverage is additive. The browser seam cannot establish live Azure reliability, wording quality or provider costs.

## Out of Scope

Dynamic commentary improvements, provider tuning, new capabilities, route migration, changes to authorization, additional persistence, publication of repairs, redesign of local task panels and production rollout are separate decisions.

## Further Notes

Planning baseline is origin/main at 198db228d3c12a34d37e96e9c5e481279ac793d3. Recheck current integration sources before implementation. Tickets 01–04 can use the existing shell, request lifecycle, confirmed transitions and tool stream independently. Shared renderer edits require coordinated integration and combined replay.

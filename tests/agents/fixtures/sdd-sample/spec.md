# Spec: Saved contributor check commands

## Problem Statement

Contributors repeatedly look up the same focused verification command when returning to a ticket.

## Solution

Let a contributor save a named check command and list saved commands in a local CLI. Listing displays commands for the contributor to run.

## User Stories

1. As a contributor, I want to save a named command, so that I can reuse it later.
2. As a contributor, I want to list saved commands, so that I can find the right focused check.

## Implementation Decisions

- Store named commands in a local JSON file selected by the caller.
- Saving an existing name replaces its command; blank names or commands are rejected without changing saved data.
- Listing an absent store returns an empty list. Listing malformed data reports an error without changing the store.
- Ticket 01 delivers saving; ticket 02 adds listing over the agreed store format.

## Testing Decisions

- Test external behavior through the existing contributor CLI seam, using temporary stores and process exit/output assertions.
- Saving is verified by saving a command, restarting the CLI, then replacing the same name and observing the saved result. Invalid input preserves existing data.
- Listing is verified for an empty store, persisted commands after restart, and malformed data.
- Prior art: CLI subprocess tests under `tests/agents/`.

## Out of Scope

Executing saved commands, remote storage and changes to product-runtime tasks.

## Further Notes

Controlled planning fixture for feature 010 ticket 02; this is sample input for ticket 03, with no implementation authorization.

Dry-run conversation: “I want to save a named check command locally, replace it by name, and list saved commands later. Never run them.” The sample user agreed the existing CLI seam and the two-ticket breakdown above. Both tickets are initially unstarted: the frontier is 01, while 02 waits on 01. A worker brief reads this spec plus the selected ticket; 01 covers story 1, and 02 covers story 2. No supporting research, data-model or contract note is needed for this small example.

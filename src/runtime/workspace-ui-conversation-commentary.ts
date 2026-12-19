/**
 * Browser-side display for role-bound specialist commentary and confirmed transitions (feature 018).
 * Strictly non-authoritative: never sets result badges, approvals, actions, or completion state.
 */
export const CONVERSATION_COMMENTARY = String.raw`
  var ALLOWED_SPEAKER_ROLES = {
    assistant: "Assistant",
    investigator: "Investigator",
    coder: "Coder",
    reviewer: "Reviewer",
    runtime: "Runtime"
  };

  function isCommentaryEvent(ev) {
    return ev && (ev.stage === "commentary" || ev.stage === "confirmed_transition");
  }

  function renderCommentaryEntry(ev) {
    var d = ev.details || {};
    var roleKey = Object.hasOwn(ALLOWED_SPEAKER_ROLES, d.role) ? d.role : "runtime";
    var speaker = ALLOWED_SPEAKER_ROLES[roleKey];
    var isConfirmed = ev.stage === "confirmed_transition" && d.confirmedOutcome === true && (roleKey === "runtime" || roleKey === "assistant");
    var card = h("div", isConfirmed ? "conv-confirmed" : "conv-commentary");
    card.setAttribute("data-role", roleKey);
    if (typeof d.eventId === "string" && d.eventId) card.setAttribute("data-event-id", d.eventId);
    if (typeof d.transition === "string" && d.transition) card.setAttribute("data-transition", d.transition);
    var head = h("div", "conv-commentary-head");
    head.appendChild(h("strong", null, speaker));
    head.appendChild(h("span", isConfirmed ? "conv-tag confirmed" : "conv-tag commentary", isConfirmed ? "Confirmed" : "Specialist commentary"));
    if (!isConfirmed && d.fallback === true) head.appendChild(h("span", "conv-tag", "Update"));
    card.appendChild(head);
    card.appendChild(h("p", "conv-commentary-text", ev.summary));
    return card;
  }

  function renderCommentaryFeed(container, events, sharedSeen) {
    if (!Array.isArray(events) || !events.length) return;
    var seen = sharedSeen || {};
    var feed = h("section", "conv-commentary-feed");
    feed.setAttribute("aria-label", "Specialist commentary and confirmed updates");
    var count = 0;
    events.forEach(function (ev) {
      if (!isCommentaryEvent(ev)) return;
      var eid = ev.details && typeof ev.details.eventId === "string" ? ev.details.eventId : "";
      if (eid && Object.hasOwn(seen, eid)) return;
      if (eid) seen[eid] = true;
      feed.appendChild(renderCommentaryEntry(ev));
      count += 1;
    });
    if (count > 0) container.appendChild(feed);
  }
`;

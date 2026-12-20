/**
 * Browser-side display for role-bound specialist commentary and confirmed transitions (feature 018).
 * Strictly non-authoritative: never sets result badges, approvals, actions, or completion state.
 */
export const CONVERSATION_COMMENTARY = String.raw`
  var ALLOWED_SPEAKER_ROLES = {
    assistant: "Trợ lý",
    investigator: "Điều tra viên",
    coder: "Kỹ sư mã nguồn",
    reviewer: "Người đánh giá",
    runtime: "Hệ thống"
  };

  function isCommentaryEvent(ev) {
    return ev && (ev.stage === "commentary" || ev.stage === "confirmed_transition");
  }

  function renderCommentaryEntry(container, ev, seen) {
    var id = ev.details?.eventId;
    if (id && seen && Object.hasOwn(seen, id)) return;
    if (id && seen) seen[id] = true;
    var d = ev.details || {};
    var roleKey = Object.hasOwn(ALLOWED_SPEAKER_ROLES, d.role) ? d.role : "runtime";
    var speaker = ALLOWED_SPEAKER_ROLES[roleKey];
    var isConfirmed = ev.stage === "confirmed_transition" && d.confirmedOutcome === true && (roleKey === "runtime" || roleKey === "assistant");
    var card = ev.card || h("div", isConfirmed ? "conv-confirmed" : "conv-commentary");
    if (!isConfirmed || ev.card) {
      if(isConfirmed) card.className="conv-confirmed";
      ev.card=card;
      card.replaceChildren();
      card.removeAttribute("data-provisional");
      card.setAttribute("aria-live","off");
    }
    card.setAttribute("data-role", roleKey);
    if (typeof d.eventId === "string" && d.eventId) card.setAttribute("data-event-id", d.eventId);
    if (typeof d.transition === "string" && d.transition) card.setAttribute("data-transition", d.transition);
    var head = h("div", "conv-commentary-head");
    head.appendChild(h("strong", null, speaker));
    head.appendChild(h("span", isConfirmed ? "conv-tag confirmed" : "conv-tag commentary", isConfirmed ? "Đã xác nhận" : "Ghi chú chuyên môn"));
    if (!isConfirmed && d.fallback === true) head.appendChild(h("span", "conv-tag", "Cập nhật"));
    card.appendChild(head);
    card.appendChild(h("p", "conv-commentary-text", ev.summary));
    container.appendChild(card);
  }
`;

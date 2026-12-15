/** Initial browser client hook for Ticket 01 Questions slice; implemented by Ticket 01. */
export const CONVERSATION_QUESTIONS_SCRIPT = String.raw`
  sliceHandlers.questions = {
    render: function (thread, ctx) {
      thread.appendChild(ctx.h("div", "conv-card", "Ask codebase slice ready."));
    },
    submit: async function () {}
  };
`;

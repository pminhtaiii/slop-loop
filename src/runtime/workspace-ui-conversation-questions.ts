/**
 * Browser client slice for Conversational Studio Ask Codebase (UC-02).
 * Uses streaming SSE activity updates, single authorized refreshes, safe textContent DOM,
 * same-session follow-ups, expired-session draft recovery, and zero periodic polling.
 */
export const CONVERSATION_QUESTIONS_SCRIPT = String.raw`
  sliceHandlers.questions = (function () {
    function renderCitation(card, cit, ctx) {
      var loc = (cit.path || "file") + ":" + (cit.startLine || 1) + (cit.endLine && cit.endLine !== cit.startLine ? "-" + cit.endLine : "");
      var det = ctx.h("details", "conv-artifact");
      var sumText = loc + (cit.symbol ? " · " + cit.symbol : "");
      det.appendChild(ctx.h("summary", "conv-artifact-head mono", sumText));
      det.appendChild(ctx.h("pre", null, cit.excerpt || ("Verified span " + loc)));
      card.appendChild(det);
    }

    function renderTurnResult(card, result, ctx) {
      if(ctx.state.questions.autoTarget && (result.kind==="insufficient-evidence" || (result.status==="completed"&&!result.citations?.length&&!result.clarification))){
        card.appendChild(ctx.h("p",null,"Insufficient evidence to answer this question."));
      } else if (Array.isArray(result.claims) && result.claims.length) {
        result.claims.forEach(function (cl) {
          var cell = ctx.h("div", "conv-kv-cell");
          if (cl.kind) cell.appendChild(ctx.h("div", "conv-kv-label", cl.kind));
          cell.appendChild(ctx.h("p", null, cl.text || ""));
          card.appendChild(cell);
        });
      } else if (result.answer || result.explanation || result.message) {
        card.appendChild(ctx.h("p", null, result.answer || result.explanation || result.message));
      }

      if (result.clarification && result.clarification.question) {
        var clarBox = ctx.h("div", "conv-kv-cell");
        clarBox.appendChild(ctx.h("div", "conv-kv-label", "Clarification Needed"));
        clarBox.appendChild(ctx.h("p", null, result.clarification.question));
        if (result.clarification.explanation) clarBox.appendChild(ctx.h("div", "muted", result.clarification.explanation));
        card.appendChild(clarBox);
      }

      if (Array.isArray(result.limitations) && result.limitations.length) {
        card.appendChild(ctx.h("div", "conv-label", "Limitations"));
        var ul = document.createElement("ul");
        result.limitations.forEach(function (lim) {
          ul.appendChild(ctx.h("li", null, String(lim)));
        });
        card.appendChild(ul);
      }

      if (Array.isArray(result.citations) && result.citations.length) {
        card.appendChild(ctx.h("div", "conv-label", "Cited Files (" + result.citations.length + ")"));
        result.citations.forEach(function (cit) {
          renderCitation(card, cit, ctx);
        });
      }
    }

    function syncComposer(ctx) {
      var q = ctx.state.questions;
      var fieldsEl = ctx.byId("conv-slice-fields");
      if (fieldsEl) {
        ctx.clearEl(fieldsEl);
        fieldsEl.classList.add("hidden");
      }
      var submitBtn = ctx.byId("conv-submit-btn");
      var promptInput = ctx.byId("conv-prompt-input");
      var blocked = Boolean(ctx.state.streamBroken || ctx.state.pendingSubmit || q.pendingActivityId || q.expired);
      if (submitBtn) submitBtn.disabled = blocked;
      if (promptInput) {
        promptInput.placeholder =
          q.sessionId && q.taskId && q.taskId !== "pending" && !q.expired
            ? "Ask a follow-up question in this session..."
            : "Ask a read-only question about the codebase...";
      }
    }

    async function refreshSession(ctx) {
      var q = ctx.state.questions;
      if (!q.sessionId || q.admitting) return;
      var session = q.sessionId, generation = ++q.generation;
      function current() { return ctx.state.workflow === "questions" && q.generation === generation && q.sessionId === session; }
      ctx.state.pendingSubmit = true;
      try {
        var snap = await ctx.apiCall("questionSessionRefresh", { sessionId: q.sessionId });
        if (!current()) return;
        if (!snap || typeof snap !== "object" || !snap.status) throw new Error("Invalid question state.");
        if (["accepted","queued","running","accounting-pending"].includes(snap.status)) {
          ctx.state.pendingSubmit = false;
          ctx.state.streamBroken = true;
          ctx.setStatus(snap.status==="accounting-pending"?"Accounting pending":"Still running");
          return ctx.renderAll();
        }
        if (snap.status === "refused") {
          startFreshDraft(ctx);
          ctx.state.error = "Question refused. Choose a project and try again.";
          return ctx.renderAll();
        }
        var pending = q.unconfirmed;
        if (pending && !snap.expired) {
          if (!snap.activityId || snap.submissionId !== pending.submissionId || q.turns.some(function(t){return t.activityId===snap.activityId;})) {
            throw new Error("Submission not confirmed. Refresh session state.");
          }
          q.turns.push({question:pending.text,activityId:snap.activityId});
        }
        if(q.autoKey)clearAuto(q);
        q.unconfirmed = null;
        q.sessionId = snap.sessionId || q.sessionId;
        if (typeof snap.sessionVersion === "number") q.sessionVersion = snap.sessionVersion;
        if (snap.taskId) q.taskId = snap.taskId;
        if (snap.turnId !== undefined) q.turnId = snap.turnId;
        q.clarificationId = snap.clarification && snap.clarification.clarificationId ? snap.clarification.clarificationId : null;
        q.expired = Boolean(snap.expired);
        q.lastResult = snap;
        var lastTurn = q.turns.length ? q.turns[q.turns.length - 1] : null;
        var same = lastTurn && (!snap.activityId || snap.activityId === lastTurn.activityId);
        var completed = snap.status === "completed" || Boolean(snap.clarification);
        if (same && !lastTurn.result) {
          if (completed || q.expired) {
            lastTurn.result = snap;
            lastTurn.failed = false;
            lastTurn.error = null;
          } else {
            lastTurn.failed = true;
            lastTurn.error = snap.status === "interrupted" ? "Question interrupted before an answer was saved." : lastTurn.error || "Question unfinished.";
          }
        }
        ctx.state.streamBroken = false;
        ctx.state.error = null;
        ctx.state.pendingSubmit = false;
        ctx.setStatus(q.expired ? "Session Expired" : snap.status === "interrupted" ? "Interrupted" : !same || !completed ? "Failed" : snap.clarification ? "Clarification Needed" : "Answered");
      } catch (err) {
        if (!current()) return;
        ctx.state.pendingSubmit = false;
        ctx.state.streamBroken = true;
        ctx.state.error = (err && err.message) || "Refresh failed.";
      }
      ctx.renderAll();
    }

    function startFreshDraft(ctx) {
      var q = ctx.state.questions;
      ++q.generation;
      var draft = q.freshDraft || q.draft || "";
      q.sessionId = null;
      q.autoTarget = null;
      clearAuto(q);
      q.sessionVersion = 0;
      q.unconfirmed = null;
      q.taskId = null;
      q.turnId = null;
      q.clarificationId = null;
      q.expired = false;
      q.pendingActivityId = null;
      ctx.state.error = null;
      ctx.state.streamBroken = false;
      ctx.state.pendingSubmit = false;
      ctx.setStatus("Ready");
      var promptInput = ctx.byId("conv-prompt-input");
      if (promptInput) {
        if (draft && !promptInput.value) promptInput.value = draft;
        promptInput.focus();
      }
      ctx.renderAll();
    }

    return {
      render: function (thread, ctx) {
        var q = ctx.state.questions;
        syncComposer(ctx);

        if(q.autoTarget)thread.appendChild(ctx.h("p",null,"Auto selected Ask codebase for "+q.autoTarget));
        if (!q.turns.length) {
          var intro = ctx.h("div", "conv-card");
          intro.appendChild(ctx.h("strong", null, "Ask codebase (Read-only UC-02)"));
          intro.appendChild(ctx.h("p", "muted", "Ask a repository question to watch live retrieval progress, inspect cited file spans, and continue in the same session."));
          thread.appendChild(intro);
        }

        q.turns.forEach(function (turn) {
          thread.appendChild(ctx.h("div", "conv-bubble", turn.question));
          var card = ctx.h("div", "conv-card");
          var head = ctx.h("div", "conv-kv");
          var statusText = turn.result
            ? (turn.result.expired ? "Session expired" : (turn.result.kind || turn.result.status || "Answered"))
            : (turn.error ? "Failed" : "Searching…");
          head.appendChild(ctx.h("strong", null, "Ask codebase"));
          head.appendChild(ctx.h("span", "conv-badge", statusText));
          card.appendChild(head);

          ctx.renderActivityDetails(card, turn.activityId, !turn.result && !turn.error);

          if (turn.result) {
            renderTurnResult(card, turn.result, ctx);
          } else if (turn.error) {
            card.appendChild(ctx.h("p", "bad-text", turn.error));
          }
          thread.appendChild(card);
        });

        if (ctx.state.streamBroken && !q.admitting) {
          var recCard = ctx.h("div", "conv-card error");
          recCard.setAttribute("role", "status");
          recCard.appendChild(ctx.h("strong", null, "Actions paused"));
          recCard.appendChild(ctx.h("p", "muted", "Pending actions are disabled until authorized session state is refreshed."));
          var recActions = ctx.h("div", "conv-actions");
          if (q.sessionId) {
            var refBtn = ctx.h("button", "primary", "Refresh session state");
            refBtn.type = "button";
            refBtn.addEventListener("click", function () {
              void refreshSession(ctx);
            });
            recActions.appendChild(refBtn);
          }
          var resetBtn = ctx.h("button", null, "Start fresh question");
          resetBtn.type = "button";
          resetBtn.addEventListener("click", function () {
            startFreshDraft(ctx);
          });
          if(!q.autoKey)recActions.appendChild(resetBtn);
          recCard.appendChild(recActions);
          thread.appendChild(recCard);
        }

        if (q.expired) {
          var expCard = ctx.h("div", "conv-card error");
          expCard.setAttribute("role", "status");
          expCard.appendChild(ctx.h("strong", null, "Session expired"));
          expCard.appendChild(ctx.h("p", null, "This question session expired. Start a fresh question to continue without auto-submitting."));
          var expActions = ctx.h("div", "conv-actions");
          var freshBtn = ctx.h("button", "primary", "Start fresh question");
          freshBtn.type = "button";
          freshBtn.addEventListener("click", function () {
            startFreshDraft(ctx);
          });
          expActions.appendChild(freshBtn);
          expCard.appendChild(expActions);
          thread.appendChild(expCard);
        }
      },

      submit: async function (ctx, admission) {
        var q = ctx.state.questions;
        var promptInput = ctx.byId("conv-prompt-input");
        var text = admission ? admission.text : promptInput && promptInput.value ? promptInput.value.trim() : "";
        if (!text) {
          if (promptInput) promptInput.focus();
          return;
        }
        if (ctx.state.pendingSubmit || q.pendingActivityId || ctx.state.streamBroken || q.expired) return;

        ctx.state.pendingSubmit = true;
        ctx.state.error = null;
        q.admitting = true;
        ++q.generation;
        q.freshDraft = text;
        q.draft = "";
        if (promptInput&&(!admission||promptInput.value===admission.original)) promptInput.value = "";
        ctx.setStatus("Submitting...");
        ctx.renderAll();

        var isFollowUp = Boolean(q.sessionId && q.taskId && q.taskId !== "pending" && !q.expired);
        var submissionId = isFollowUp && globalThis.crypto?.randomUUID();
        try {
          var startRes = admission ? admission : isFollowUp
            ? await ctx.apiCall(
                "questionTurnAsync",
                { sessionId: q.sessionId, taskId: q.taskId },
                {
                  question: text,
                  submissionId: submissionId || undefined,
                  expectedSessionVersion: q.sessionVersion || 1,
                  expectedTurnId: q.turnId,
                  ...(q.clarificationId ? { clarificationId: q.clarificationId } : {}),
                },
              )
            : await ctx.apiCall(
                "questionAskAsync",
                {},
                {
                  question: text,
                  ...(ctx.state.target?{selection:ctx.state.target.selection}:q.repositoryId ? { repositoryId: q.repositoryId } : {}),
                },
              );

          q.admitting = false;
          var activityId = startRes && startRes.activityId;
          if (!activityId) throw new Error("Missing activityId from server.");
          if (startRes.sessionId) q.sessionId = startRes.sessionId;
          if (startRes.taskId && startRes.taskId !== "pending") q.taskId = startRes.taskId;
          q.pendingActivityId = activityId;

          var turn = { question: text, activityId: activityId, result: null, error: null, failed: false };
          q.turns.push(turn);
          q.attach = function () {
            q.attach = null;
            ctx.state.pendingSubmit = true;
            ctx.setStatus("Submitted");
            ctx.renderAll();

            ctx.connectActivityStream(activityId, {
              onEvent: function (ev) {
                if (ev.details) {
                  if (typeof ev.details.sessionId === "string") q.sessionId = ev.details.sessionId;
                  if (typeof ev.details.taskId === "string") q.taskId = ev.details.taskId;
                  if (typeof ev.details.turnId === "string") q.turnId = ev.details.turnId;
                  if (typeof ev.details.sessionVersion === "number") q.sessionVersion = ev.details.sessionVersion;
                  if (ev.details.expired === true) q.expired = true;
                }
                if (ev.kind === "failed") {
                  if (ev.outcomeCode === "SESSION_EXPIRED") q.expired = true;
                  turn.failed = true;
                  turn.error = ev.summary || "Question failed.";
                }
              },
              onTerminal: async function () {
                q.pendingActivityId = null;
                if (q.expired || !q.sessionId) {
                  ctx.state.pendingSubmit = false;
                  ctx.setStatus(q.expired ? "Session Expired" : "Failed");
                  return;
                }
                await refreshSession(ctx);
              },
              onFailure: function (msg) {
                q.pendingActivityId = null;
                ctx.state.pendingSubmit = false;
                turn.error = msg;
                ctx.renderAll();
              },
            });
          };
          if (ctx.state.workflow === "questions") q.attach();
        } catch (err) {
          q.admitting = false;
          if (submissionId && (!err.status || err.status >= 500)) q.unconfirmed = {submissionId:submissionId,text:text};
          if (ctx.state.workflow !== "questions") {
            q.blocked = !err.status || err.status >= 500;
            if (!q.blocked && !q.draft) q.draft = text;
            q.error = q.blocked ? "Outcome unknown. Inspect session state." : err.message;
            return;
          }
          ctx.state.pendingSubmit = false;
          q.pendingActivityId = null;
          ctx.state.streamBroken = !err.status || err.status >= 500;
          ctx.state.error = ctx.state.streamBroken ? "Outcome unknown. Inspect session state." : err.message;
          if (!q.unconfirmed && promptInput && !promptInput.value) promptInput.value = text;
          ctx.setStatus("Error");
          ctx.renderAll();
        }
      },
    };
  })();
`;

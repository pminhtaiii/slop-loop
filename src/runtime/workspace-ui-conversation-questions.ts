import { RAG_CHAT } from './studio-rag-chat.ts';
/**
 * Browser client slice for Conversational Studio Ask Codebase (UC-02).
 * Uses streaming SSE activity updates, single authorized refreshes, safe textContent DOM,
 * same-session follow-ups, expired-session draft recovery, and zero periodic polling.
 */
export const CONVERSATION_QUESTIONS_SCRIPT = String.raw`
  ${RAG_CHAT}
  sliceHandlers.questions = (function () {
    function questionOutcome(result) {
      if (!result || typeof result !== "object") return { label: "Unknown", status: "Outcome unknown", blocked: true };
      if (result.expired) return { label: "Session Expired", status: "Session Expired", blocked: true };
      if (result.kind === "insufficient-evidence") return { label: "Insufficient Evidence", status: "Insufficient Evidence", blocked: false, noSource: true };
      if (result.kind === "not-found") return { label: "Not Found", status: "Not Found", blocked: false };
      if (result.kind === "budget-exhausted") return { label: "Budget Exhausted", status: "Budget Exhausted", blocked: true };
      if (result.kind === "blocked") return { label: "Blocked", status: "Blocked", blocked: true };
      if (result.kind === "failed") return { label: "Failed", status: "Failed", blocked: true };
      if (result.kind === "awaiting-clarification" || result.clarification) return { label: "Clarification needed", status: "Clarification Needed", blocked: false };
      if (result.kind === "answered") return { label: "Answered", status: "Answered", blocked: false };
      return { label: "Unknown", status: "Outcome unknown", blocked: true };
    }

    function renderTurnResult(card, result, ctx, turn) {
      var outcome = questionOutcome(result);
      var noEvidence = outcome.noSource || (ctx.state.questions.autoTarget && result.status === "completed" && !result.citations?.length && !result.clarification);
      if (outcome.blocked && !result.expired && ["budget-exhausted", "blocked", "failed"].includes(result.kind)) {
        var blockMsg = result.kind === "budget-exhausted"
          ? "The request reached its budget limit. Start a new question or narrow its scope."
          : result.kind === "blocked"
            ? "The policy or current session state blocked the request. No changes were made."
            : "Unable to finish the question. Refresh the session state or start a new question.";
        card.appendChild(ctx.h("p", "bad-text", blockMsg));
        if (result.explanation || result.message) card.appendChild(ctx.h("p", "muted", result.explanation || result.message));
      } else if (result.kind === "not-found") {
        card.appendChild(ctx.h("p", null, "Not found in the repository."));
        if (result.explanation) card.appendChild(ctx.h("p", "muted", result.explanation));
      } else if (noEvidence) {
        card.appendChild(ctx.h("p", null, "The repository does not provide enough evidence to answer this question."));
        if (result.explanation || result.message) card.appendChild(ctx.h("p", "muted", result.explanation || result.message));
      } else if (Array.isArray(result.claims) && result.claims.length) {
        result.claims.forEach(function(cl){renderRagClaim(card,cl,result);});
      } else if (result.answer || result.explanation || result.message) {
        card.appendChild(ctx.h("p", null, result.answer || result.explanation || result.message));
      }

      if (result.clarification && result.clarification.question) {
        var clarBox = ctx.h("div", "conv-kv-cell");
        clarBox.appendChild(ctx.h("div", "conv-kv-label", "Clarification needed"));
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

      ragActions(card, noEvidence && !result.citations?.length ? { ...result, citations: [] } : result, turn);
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
            ? "Ask a follow-up question…"
            : "Ask a repository question…";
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
          ctx.state.error = "Question refused. Choose an eligible project and try again.";
          return ctx.renderAll();
        }
        var pending = q.unconfirmed;
        if (pending && !snap.expired) {
          if (!snap.activityId || snap.submissionId !== pending.submissionId || q.turns.some(function(t){return t.activityId===snap.activityId;})) {
            throw new Error("Submission unconfirmed. Refresh the session state.");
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
        var outcome = questionOutcome(snap);
        if (same && !lastTurn.result) {
          if (completed || q.expired) {
            lastTurn.result = snap;q.scroll=true;
            lastTurn.failed = Boolean(outcome.blocked);
            lastTurn.error = null;
          } else {
            lastTurn.failed = true;
            lastTurn.error = snap.status === "interrupted" ? "The question was interrupted before an answer was saved." : lastTurn.error || "The question is incomplete.";
          }
        }
        ctx.state.streamBroken = false;
        ctx.state.error = null;
        ctx.state.pendingSubmit = false;
        ctx.setStatus(q.expired ? "Session Expired" : snap.status === "interrupted" ? "Interrupted" : !same || !completed ? "Failed" : outcome.status);
      } catch (err) {
        if (!current()) return;
        ctx.state.pendingSubmit = false;
        ctx.state.streamBroken = true;
        ctx.state.error = (err && err.safeMessage) || (err && err.message) || "Unable to refresh the session. Try again.";
      }
      ctx.renderAll();
    }

    function startFreshDraft(ctx) {
      var q = ctx.state.questions;
      ++q.generation;
      var draft = q.freshDraft || q.draft || "";
      q.sessionId = null;
      q.project = null;
      q.turns = [];
      q.lastResult = null;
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
          intro.classList.add("rag-welcome");
          intro.appendChild(ctx.h("strong", null, "What would you like to know about the codebase?"));
          var fallbackHeading = (ctx.byId("rag-project")?.textContent || "").trim();
          var projectName = q.project || ctx.state.target?.name || (fallbackHeading && fallbackHeading !== "Codebase Q&A" && fallbackHeading !== "Ask codebase" ? fallbackHeading : "");
          if (projectName) intro.appendChild(ctx.h("p", "muted", "Project: " + projectName + " · Read-only repository access"));
          else intro.appendChild(ctx.h("p", "muted", "Ask a question, inspect citations, and follow up in the same conversation."));
          thread.appendChild(intro);
        }

        q.turns.forEach(function (turn) {
          thread.appendChild(ctx.h("div", "conv-bubble", turn.question));
          var card = ctx.h("div", "conv-card");
          var head = ctx.h("div", "conv-kv");
          var statusText = turn.result
            ? questionOutcome(turn.result).label
            : (turn.error ? "Failed" : "Searching…");
          head.appendChild(ctx.h("strong", null, "Ask codebase"));
          head.appendChild(ctx.h("span", "conv-badge", statusText));
          card.appendChild(head);
          if(turn.result){card.classList.add("rag-answer"); head.className="rag-name";head.firstChild.textContent="slop-loop";}

          ctx.renderActivityDetails(card, turn.activityId, !turn.result && !turn.error);

          if (turn.result) {
            renderTurnResult(card, turn.result, ctx, turn);
          } else if (turn.error) {
            card.appendChild(ctx.h("p", "bad-text", turn.error));
          }
          thread.appendChild(card);
        });

        if(q.scroll){ q.scroll=false; thread.lastChild?.scrollIntoView?.({block:"nearest"}); }
        if (ctx.state.streamBroken && !q.admitting) {
          var recCard = ctx.h("div", "conv-card error");
          recCard.setAttribute("role", "status");
          recCard.appendChild(ctx.h("strong", null, "Actions paused"));
          recCard.appendChild(ctx.h("p", "muted", "Submitting is paused until the session state is refreshed. Requests are not retried automatically."));
          var recActions = ctx.h("div", "conv-actions");
          if (q.sessionId) {
            var refBtn = ctx.h("button", "primary", "Refresh session state");
            refBtn.type = "button";
            refBtn.addEventListener("click", function () {
              void refreshSession(ctx);
            });
            recActions.appendChild(refBtn);
          }
          var resetBtn = ctx.h("button", null, "New question");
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
          expCard.appendChild(ctx.h("strong", null, "Session Expired"));
          expCard.appendChild(ctx.h("p", null, "This session expired. Select New question to keep the draft and continue manually."));
          var expActions = ctx.h("div", "conv-actions");
          var freshBtn = ctx.h("button", "primary", "New question");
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
          if (!activityId) throw new Error("The host returned an invalid activity ID.");
          if (startRes.sessionId) q.sessionId = startRes.sessionId;
          if (startRes.taskId && startRes.taskId !== "pending") q.taskId = startRes.taskId;
          q.pendingActivityId = activityId;

          var turn = { question: text, activityId: activityId, result: null, error: null, failed: false };
          q.turns.push(turn);
          q.attach = function () {
            q.attach = null;
            ctx.state.pendingSubmit = true;
            q.scroll=true;ctx.setStatus("Submitted");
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
                  turn.error = ev.summary || "The question failed.";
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
            q.error = q.blocked ? "Submission outcome unknown. Check the session state before continuing." : (err.safeMessage || err.message);
            return;
          }
          ctx.state.pendingSubmit = false;
          q.pendingActivityId = null;
          ctx.state.streamBroken = !err.status || err.status >= 500;
          ctx.state.error = ctx.state.streamBroken ? "Submission outcome unknown. Check the session state before continuing." : (err.safeMessage || err.message);
          if (!q.unconfirmed && promptInput && !promptInput.value) promptInput.value = text;
          ctx.setStatus("Error");
          ctx.renderAll();
        }
      },
    };
  })();
`;

/**
 * Ask Codebase view rendering & action fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

import { WORKSPACE_UI_TRIAGE_SCRIPT } from './workspace-ui-triage.ts';

const WORKSPACE_UI_UC02_SCRIPT = String.raw`
  function isUc02InFlight(status) {
    return status === "accepted" || status === "queued" || status === "running";
  }

  async function pollUc02Operation(opId, reqSeq) {
    state.uc02PendingOpId = opId;
    var op = null;
    for (var i = 0; i < 30; i++) {
      op = await routeApi("questionOperation", { operationId: opId });
      if (reqSeq !== state.uc02Seq) return;
      if (!isUc02InFlight(op.status)) break;
      await new Promise(function (resolve) { setTimeout(resolve, 250); });
    }
    if (typeof op.sessionVersion === "number") state.uc02SessionVersion = op.sessionVersion;
    if (op.turnId) state.uc02TurnId = op.turnId;
    var opResult = op.result && typeof op.result === "object" ? op.result : null;
    if (opResult && opResult.kind === "awaiting-clarification" && opResult.clarification && opResult.clarification.clarificationId) {
      state.uc02ClarificationId = opResult.clarification.clarificationId;
    } else if (!isUc02InFlight(op.status)) {
      state.uc02ClarificationId = null;
    }
    state.uc02Result = op;
    if (isUc02InFlight(op.status)) {
      setStatus("Pending", "warn");
    } else {
      state.uc02PendingOpId = null;
      setStatus(op.status === "completed" ? "Answered" : "Done", op.status === "completed" ? "ok" : "warn");
    }
  }

  async function refreshUc02Pending() {
    if (!state.uc02PendingOpId || state.uc02Loading) return;
    var reqSeq = ++state.uc02Seq;
    state.selectedUcHistory = null;
    state.activeUcHistId = null;
    state.uc02Loading = true;
    state.error = null;
    renderAll();
    try {
      await pollUc02Operation(state.uc02PendingOpId, reqSeq);
      if (reqSeq === state.uc02Seq && state.uc02Result && state.uc02Result.status === "completed" && state.uc02LastQuestion) {
        recordUcHistory("rag", state.uc02LastQuestion, state.uc02Result);
      }
    } catch (err) {
      if (reqSeq === state.uc02Seq) {
        state.error = formatFriendlyError(err);
        if (isUpstreamUnavailable(err)) setStatus("Local", "");
        else setStatus("Error", "err");
      }
    } finally {
      if (reqSeq === state.uc02Seq) {
        state.uc02Loading = false;
        renderAll();
      }
    }
  }

  async function askCodebase(question) {
    var trimmed = (question || "").trim();
    if (!trimmed || state.uc02Loading) return;
    var reqSeq = ++state.uc02Seq;
    state.selectedUcHistory = null;
    state.activeUcHistId = null;
    state.error = null;
    state.previewMsg = null;
    state.uc02Loading = true;
    state.uc02Result = null;
    state.uc02LastQuestion = trimmed;
    renderAll();
    try {
      var targetRepo = state.repositoryIds.indexOf(activeRepoName()) !== -1 ? activeRepoName() : (state.repositoryIds[0] || "repo-1");
      if (state.uc02Repo !== targetRepo) {
        state.uc02TaskId = null;
        state.uc02TurnId = null;
        state.uc02ClarificationId = null;
        state.uc02PendingOpId = null;
        state.uc02Repo = targetRepo;
      }
      if (!state.uc02SessionId) {
        var sess = await routeApi("questionSessions", {}, {}, { "Idempotency-Key": "ui-sess-" + Date.now() + "-" + reqSeq });
        if (reqSeq !== state.uc02Seq) return;
        state.uc02SessionId = sess.sessionId;
        state.uc02SessionVersion = typeof sess.sessionVersion === "number" ? sess.sessionVersion : (typeof sess.version === "number" ? sess.version : 1);
      }
      var turnBody = { expectedSessionVersion: state.uc02SessionVersion, expectedTurnId: state.uc02TurnId, question: trimmed };
      if (state.uc02ClarificationId) turnBody.clarificationId = state.uc02ClarificationId;
      var opReceipt =
        state.uc02TaskId && state.uc02TurnId
          ? await routeApi(
              "questionTurn",
              { sessionId: state.uc02SessionId, taskId: state.uc02TaskId },
              turnBody,
              { "Idempotency-Key": "ui-turn-" + Date.now() + "-" + reqSeq },
            )
          : await routeApi(
              "questionTask",
              { sessionId: state.uc02SessionId },
              { expectedSessionVersion: state.uc02SessionVersion, repositoryId: targetRepo, question: trimmed },
              { "Idempotency-Key": "ui-ask-" + Date.now() + "-" + reqSeq },
            );
      if (reqSeq !== state.uc02Seq) return;
      if (opReceipt.taskId) state.uc02TaskId = opReceipt.taskId;
      if (typeof opReceipt.sessionVersion === "number") state.uc02SessionVersion = opReceipt.sessionVersion;
      if (opReceipt.operationId) {
        await pollUc02Operation(opReceipt.operationId, reqSeq);
        if (state.uc02Result && state.uc02Result.status === "completed") {
          recordUcHistory("rag", trimmed, state.uc02Result);
        }
      } else {
        state.uc02Result = opReceipt;
        setStatus("Pending", "warn");
      }
    } catch (err) {
      if (reqSeq !== state.uc02Seq) return;
      if (state.uc02SessionId) {
        routeApi("questionSession", { sessionId: state.uc02SessionId })
          .then(function (s) {
            if (typeof s.sessionVersion === "number") state.uc02SessionVersion = s.sessionVersion;
            else if (typeof s.version === "number") state.uc02SessionVersion = s.version;
          })
          .catch(function () {});
      }
      state.error = formatFriendlyError(err);
      if (isUpstreamUnavailable(err)) {
        state.hostMode = "standalone";
        setStatus("Local", "");
      } else if (isAuthFailure(err)) {
        state.tokenOpen = true;
        setStatus("Auth Required", "err");
      } else {
        setStatus("Error", "err");
      }
    } finally {
      if (reqSeq === state.uc02Seq) {
        state.uc02Loading = false;
        renderAll();
      }
    }
  }

  function renderUc02Section(hero) {
    var hist = state.selectedUcHistory && state.selectedUcHistory.workflow === "rag" ? state.selectedUcHistory : null;
    if (state.workflow !== "rag" || (!hist && !state.uc02Loading && !state.uc02Result && !state.uc02PendingOpId)) return;
    var questionText = hist ? hist.title : state.uc02LastQuestion;
    if (questionText) {
      var qBubble = el("div", "msg user");
      qBubble.appendChild(el("div", "msg-head", hist ? "Saved Question" : "Question"));
      qBubble.appendChild(el("div", null, questionText));
      hero.appendChild(qBubble);
    }
    var card = el("div", "msg");
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Ask Codebase" + (!hist && state.uc02SessionId ? " • " + String(state.uc02SessionId).slice(0, 14) : "")));
    if (!hist && state.uc02Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Searching repository spans and verifying citations..."));
      hero.appendChild(card);
      return;
    }
    var res = (hist ? hist.data : state.uc02Result) || {};
    var payload = res.result && typeof res.result === "object" ? res.result : res;
    var pending = !hist && (isUc02InFlight(res.status) || Boolean(state.uc02PendingOpId));
    var pillLabel = (payload.kind && payload.kind !== "answered" ? payload.kind : res.status) || "pending";
    head.appendChild(el("span", "pill " + (res.status === "completed" ? "ok" : "warn"), pillLabel));
    if (pending && state.uc02PendingOpId) {
      var refBtn = el("button", "btn sm", "Refresh Answer");
      refBtn.type = "button";
      refBtn.addEventListener("click", refreshUc02Pending);
      head.appendChild(refBtn);
    }
    var claims = Array.isArray(payload.claims) ? payload.claims : [];
    var answerCopyText = claims.length
      ? claims.map(function (cl) { return String(cl.text || ""); }).filter(Boolean).join("\n\n")
      : String(res.answer || "");
    if (answerCopyText && !pending) {
      var copyAnsBtn = el("button", "hist-act", "Copy Answer");
      copyAnsBtn.type = "button";
      copyAnsBtn.addEventListener("click", function () {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(answerCopyText).then(function () {
            copyAnsBtn.textContent = "Copied";
            setTimeout(function () { copyAnsBtn.textContent = "Copy Answer"; }, 1200);
          }).catch(function () {});
        }
      });
      head.appendChild(copyAnsBtn);
    }
    card.appendChild(head);

    var metaModel = res.model || payload.model || (!hist ? state.modelName : undefined);
    var metaUsage = res.usage || payload.usage;
    var metaTokens =
      metaUsage && typeof metaUsage.billableTokens === "number"
        ? metaUsage.billableTokens
        : metaUsage && typeof metaUsage.totalTokens === "number"
          ? metaUsage.totalTokens
          : metaUsage && (typeof metaUsage.inputTokens === "number" || typeof metaUsage.outputTokens === "number")
            ? (metaUsage.inputTokens || 0) + (metaUsage.outputTokens || 0)
            : undefined;
    if (!pending && (metaModel || typeof metaTokens === "number")) {
      var metaParts = [];
      if (metaModel) metaParts.push("Model: " + metaModel);
      if (typeof metaTokens === "number") metaParts.push("Tokens: " + metaTokens);
      card.appendChild(el("div", "crumb", metaParts.join(" • ")));
    }
    if (claims.length) {
      card.appendChild(el("div", "msg-title", "Answer"));
      claims.forEach(function (cl) {
        var cRow = el("div", "citation-card");
        if (cl.kind) {
          var badgeRow = el("div", "msg-head");
          badgeRow.appendChild(el("span", "pill " + (cl.kind === "observation" ? "ok" : "info"), cl.kind));
          cRow.appendChild(badgeRow);
        }
        renderRichText(cRow, String(cl.text || ""));
        card.appendChild(cRow);
      });
    } else if (res.answer) {
      card.appendChild(el("div", "msg-title", "Answer"));
      renderRichText(card, String(res.answer));
    }

    if (payload.clarification && payload.clarification.question) {
      card.appendChild(el("div", "msg-title", "Clarification Needed"));
      renderRichText(card, String(payload.clarification.question));
      if (payload.clarification.explanation) {
        card.appendChild(el("div", "crumb", String(payload.clarification.explanation)));
      }
    }

    if (payload.message || payload.explanation) {
      card.appendChild(el("div", "msg-title", payload.message ? String(payload.message) : "Details"));
      if (payload.explanation) renderRichText(card, String(payload.explanation));
    }

    var limitations = Array.isArray(payload.limitations) ? payload.limitations : [];
    if (limitations.length) {
      card.appendChild(el("div", "section-label", "Limitations"));
      var limUl = document.createElement("ul");
      limitations.forEach(function (lim) {
        limUl.appendChild(el("li", null, String(lim)));
      });
      card.appendChild(limUl);
    }

    var cites = Array.isArray(payload.citations)
      ? payload.citations
      : (Array.isArray(res.citations) ? res.citations : (Array.isArray(res.evidence) ? res.evidence : (Array.isArray(res.sources) ? res.sources : [])));
    if (cites.length) {
      card.appendChild(el("div", "section-label", "Verified Citations (" + cites.length + ")"));
      cites.forEach(function (c) {
        var filePath = c.path || c.file || "";
        var rng = c.range && typeof c.range === "object" ? c.range : {};
        var startLine = Number(rng.startLine || c.startLine || c.line || 0);
        var endLine = Number(rng.endLine || c.endLine || 0);
        var cCard = el("div", "citation-card" + (filePath ? " clickable" : ""));
        var lineSuffix = startLine ? (":" + startLine + (endLine && endLine !== startLine ? "-" + endLine : "")) : "";
        var loc = (filePath || "file") + lineSuffix;
        var cRow = el("div", "msg-head");
        cRow.appendChild(el("span", "mono", loc));
        cRow.appendChild(makeCopyBtn(loc, "Copy"));
        cCard.appendChild(cRow);
        if (c.symbol || c.excerpt || c.snippet || c.evidenceId) {
          cCard.appendChild(el("div", "crumb", c.symbol || c.excerpt || c.snippet || c.evidenceId));
        }
        if (filePath) {
          cCard.title = "Open " + loc + " in Files preview";
          cCard.addEventListener("click", function () { previewFile(filePath, startLine); });
        }
        card.appendChild(cCard);
      });
    }
    renderRawJsonToggle(card, "Raw Response JSON", res);
    hero.appendChild(card);
  }
`;

export const WORKSPACE_UI_UC01_UC02_SCRIPT = `${WORKSPACE_UI_UC02_SCRIPT}\n${WORKSPACE_UI_TRIAGE_SCRIPT}`;

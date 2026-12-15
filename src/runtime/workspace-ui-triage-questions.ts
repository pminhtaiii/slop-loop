/**
 * Ask Codebase and Triage Issue view rendering & action fragment
 * for Coding Agent Studio. Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_UC01_UC02_SCRIPT = String.raw`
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
    card.appendChild(head);

    var claims = Array.isArray(payload.claims) ? payload.claims : [];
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

  function triageIssue(issueText) {
    var text = (issueText || "").trim();
    if (!text || state.uc01Loading) return;
    var active = activeRepoName();
    var targetRepo = typeof triageTarget !== "undefined" && triageTarget ? triageTarget.id : state.repositoryIds.indexOf(active) !== -1 ? active : state.repositoryIds[0];
    var payload = {
      idempotencyKey: "ui-triage-" + crypto.randomUUID(),
      issue: { title: text.split("\n")[0].slice(0, 120), body: text },
    };
    if (targetRepo) payload.repositoryId = targetRepo;
    return updateTriage(null, text, payload);
  }

  async function updateTriage(previous, text, payload) {
    if (state.uc01Loading) return;
    var reqSeq = ++state.uc01Seq;
    state.selectedUcHistory = null;
    state.activeUcHistId = null;
    state.error = null;
    state.previewMsg = null;
    state.uc01Loading = true;
    state.uc01Result = previous;
    state.uc01LastIssue = text;
    renderAll();
    try {
      var route = previous ? (payload ? "triageAnswers" : "triageSession") : "triage";
      var res = await routeApi(route, previous ? { id: previous.triageId } : {}, payload);
      if (reqSeq !== state.uc01Seq) return;
      state.uc01Result = res;
      recordUcHistory("triage", text.split("\n")[0], res);
      setStatus(res.status === "needs-info" ? "Needs information" : "Triaged", "ok");
    } catch (err) {
      if (reqSeq !== state.uc01Seq) return;
      state.error = formatFriendlyError(err);
      if (err.code === "UPSTREAM_UNCONFIGURED") {
        state.hostMode = "standalone";
        setStatus("Local", "");
      } else if (isAuthFailure(err)) {
        state.tokenOpen = true;
        setStatus("Auth Required", "err");
      } else {
        setStatus("Error", "err");
      }
    } finally {
      if (reqSeq === state.uc01Seq) {
        state.uc01Loading = false;
        renderAll();
      }
    }
  }

  function renderUc01Section(hero) {
    var hist = state.selectedUcHistory && state.selectedUcHistory.workflow === "triage" ? state.selectedUcHistory : null;
    if (state.workflow !== "triage" || (!hist && !state.uc01Loading && !state.uc01Result)) return;
    var issueText = hist ? hist.title : state.uc01LastIssue;
    if (issueText) {
      var uBubble = el("div", "msg user");
      uBubble.appendChild(el("div", "msg-head", hist ? "Saved Issue" : "Submitted Issue"));
      uBubble.appendChild(el("div", null, issueText));
      hero.appendChild(uBubble);
    }
    var card = el("div", "msg");
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Issue Triage Assessment"));
    if (!hist && state.uc01Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Evaluating issue clarity and reproduction evidence..."));
      hero.appendChild(card);
      return;
    }
    var res = (hist ? hist.data : state.uc01Result) || {};
    var outcome = res.outcome && typeof res.outcome === "object" ? res.outcome : {};
    var assessment = outcome.assessment && typeof outcome.assessment === "object" ? outcome.assessment : (res.assessment && typeof res.assessment === "object" ? res.assessment : {});
    var statusVal = res.status || outcome.status || "unknown";
    head.appendChild(el("span", "pill " + (statusVal === "assessed" || statusVal === "completed" || statusVal === "ready-for-agent" ? "ok" : "warn"), statusVal));
    card.appendChild(head);

    var labels = Array.isArray(res.labels) ? res.labels : (Array.isArray(res.recommendedLabels) ? res.recommendedLabels : (Array.isArray(res.suggestedLabels) ? res.suggestedLabels : []));
    if (labels.length) {
      var tagRow = el("div", "tag-row");
      labels.forEach(function (lbl) {
        tagRow.appendChild(el("span", "pill info", String(lbl)));
      });
      card.appendChild(tagRow);
    }

    var classification = (assessment.classification && assessment.classification.value) || res.decision || res.recommendation;
    var severity = assessment.severity && assessment.severity.value;
    var destination = assessment.destination && assessment.destination.value;
    var grid = el("div", "kv-grid");
    if (classification) grid.appendChild(kvItem("Classification", String(classification)));
    if (severity) grid.appendChild(kvItem("Severity", String(severity)));
    if (destination) grid.appendChild(kvItem("Destination", String(destination)));
    if (res.clarity || res.clarityScore !== undefined) grid.appendChild(kvItem("Clarity", String(res.clarity || res.clarityScore)));
    if (grid.childNodes.length) card.appendChild(grid);
    if (res.triageId || res.id) {
      var tid = el("div", "crumb mono", "Triage ID: " + String(res.triageId || res.id));
      tid.style.opacity = "0.7";
      tid.style.fontSize = "11px";
      card.appendChild(tid);
    }

    var summary = outcome.safeMessage || res.summary || res.rationale || res.reason;
    if (summary) {
      card.appendChild(el("div", "msg-title", "Assessment Summary"));
      renderRichText(card, String(summary));
    }

    var citations = Array.isArray(res.citations) ? res.citations : [];
    var sourceNames = new Map();
    citations.forEach(function (entry, index) {
      var location = entry.repository;
      var source = location ? location.path + ":" + location.startLine + "-" + location.endLine : entry.kind + (entry.questionId ? " " + entry.questionId : "");
      sourceNames.set(entry.id, "[" + (index + 1) + "]");
      appendTriageCitation(card,entry,"[" + (index + 1) + "] " + source);
    });
    function citationRefs(ids) {
      return (ids || []).map(function (id) { return sourceNames.get(id) || id; }).join(" ");
    }
    if (assessment.severity) {
      [["functionality", "Functionality"], ["affectedUsers", "Affected users"], ["workaround", "Workaround"]].forEach(function (pair) {
        var dimension = assessment.severity[pair[0]];
        if (dimension) card.appendChild(el("div", null, pair[1] + ": " + (dimension.known ? "" : "Unknown — ") + dimension.summary + " " + citationRefs(dimension.evidenceIds)));
      });
    }
    if (Array.isArray(assessment.uncertainties)) assessment.uncertainties.forEach(function (item) {
      card.appendChild(el("div", null, "Unknown: " + item));
    });
    var assertions = Array.isArray(assessment.assertions) ? assessment.assertions : [];
    if (assertions.length) {
      card.appendChild(el("div", "msg-title", "Findings & Assertions"));
      var aUl = document.createElement("ul");
      assertions.forEach(function (a) {
        var prefix = a.basis ? "[" + a.basis + "] " : "";
        aUl.appendChild(el("li", null, prefix + (a.text || JSON.stringify(a)) + " " + citationRefs(a.evidenceIds)));
      });
      card.appendChild(aUl);
    }

    var missing = Array.isArray(assessment.questions)
      ? assessment.questions
      : (Array.isArray(res.missingInfo) ? res.missingInfo : (Array.isArray(res.questions) ? res.questions : []));
    if (missing.length && !(res.triageId && Number.isInteger(res.version) && statusVal === "needs-info")) {
      card.appendChild(el("div", "msg-title", "Missing Information / Questions"));
      var ul = document.createElement("ul");
      missing.forEach(function (q) {
        ul.appendChild(el("li", null, typeof q === "string" ? q : (q.text || q.prompt || JSON.stringify(q))));
      });
      card.appendChild(ul);
    }

    if (res.triageId && Number.isInteger(res.version)) {
      var refresh = el("button", "btn sm", "Reload session");
      refresh.type = "button";
      refresh.onclick = function () { updateTriage(res, issueText); };
      card.appendChild(refresh);
      if (statusVal === "needs-info") missing.forEach(function (q) {
        if (!q.id) return;
        var label = el("label", null, q.text);
        var input = el("textarea");
        input.placeholder = q.reason || "Your answer";
        label.appendChild(input);
        card.appendChild(label);
        var submit = el("button", "btn sm", "Submit answer");
        submit.type = "button";
        submit.onclick = function () {
          var text = input.value.trim();
          if (!text) return;
          updateTriage(res, issueText, {
            idempotencyKey: "ui-answer-" + crypto.randomUUID(),
            expectedVersion: res.version,
            questionId: q.id,
            answers: [text]
          });
        };
        card.appendChild(submit);
      });
    }
    renderRawJsonToggle(card, "Raw Triage JSON", res);
    hero.appendChild(card);
  }

  function hasActiveUcResult() {
    var hasHist = Boolean(state.selectedUcHistory && state.selectedUcHistory.workflow === state.workflow);
    return (
      hasHist ||
      (state.workflow === "review" && (state.reviewLoading || Boolean(state.reviewResult))) ||
      (state.workflow === "triage" && (state.uc01Loading || Boolean(state.uc01Result))) ||
      (state.workflow === "rag" && (state.uc02Loading || Boolean(state.uc02Result) || Boolean(state.uc02PendingOpId))) ||
      (state.workflow === "recovery" && Boolean(state.uc04Status))
    );
  }
`;

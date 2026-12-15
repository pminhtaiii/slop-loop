/**
 * Triage Issue (UC-01) rendering & action fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_TRIAGE_SCRIPT = String.raw`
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
        var qWrap = el("div", "citation-card");
        qWrap.appendChild(el("div", "msg-title", q.text));
        var input = el("textarea", "field-input");
        input.placeholder = q.reason || "Your answer";
        input.style.marginTop = "6px";
        qWrap.appendChild(input);
        var submit = el("button", "btn primary sm", "Submit answer");
        submit.type = "button";
        submit.style.marginTop = "6px";
        submit.style.alignSelf = "flex-start";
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
        qWrap.appendChild(submit);
        card.appendChild(qWrap);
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

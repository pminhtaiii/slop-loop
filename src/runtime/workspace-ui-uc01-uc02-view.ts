/**
 * UC-02 (Ask Codebase) and UC-01 (Triage Issue) view rendering & action fragment
 * for Coding Agent Studio. Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_UC01_UC02_SCRIPT = String.raw`
  async function pollUc02Operation(opId, reqSeq) {
    state.uc02PendingOpId = opId;
    var op = null;
    for (var i = 0; i < 30; i++) {
      op = await api("GET", "/api/uc02/operations/" + encodeURIComponent(opId));
      if (reqSeq !== state.uc02Seq) return;
      if (op.status !== "queued" && op.status !== "running") break;
      await new Promise(function (resolve) { setTimeout(resolve, 250); });
    }
    if (typeof op.sessionVersion === "number") state.uc02SessionVersion = op.sessionVersion;
    if (op.turnId) state.uc02TurnId = op.turnId;
    state.uc02Result = op;
    if (op.status === "queued" || op.status === "running") {
      setStatus("Pending", "warn");
    } else {
      state.uc02PendingOpId = null;
      setStatus(op.status === "completed" ? "Answered" : "Done", op.status === "completed" ? "ok" : "warn");
    }
  }

  async function refreshUc02Pending() {
    if (!state.uc02PendingOpId || state.uc02Loading) return;
    var reqSeq = ++state.uc02Seq;
    state.uc02Loading = true;
    state.error = null;
    renderAll();
    try {
      await pollUc02Operation(state.uc02PendingOpId, reqSeq);
    } catch (err) {
      if (reqSeq === state.uc02Seq) {
        state.error = formatFriendlyError(err);
        if (isUpstreamUnavailable(err)) setStatus("Standalone", "warn");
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
        state.uc02PendingOpId = null;
        state.uc02Repo = targetRepo;
      }
      if (!state.uc02SessionId) {
        var sess = await api("POST", "/api/uc02/sessions", {}, { "Idempotency-Key": "ui-sess-" + Date.now() + "-" + reqSeq });
        if (reqSeq !== state.uc02Seq) return;
        state.uc02SessionId = sess.sessionId;
        state.uc02SessionVersion = typeof sess.version === "number" ? sess.version : 1;
      }
      var opReceipt =
        state.uc02TaskId && state.uc02TurnId
          ? await api(
              "POST",
              "/api/uc02/sessions/" + encodeURIComponent(state.uc02SessionId) + "/tasks/" + encodeURIComponent(state.uc02TaskId) + "/turns",
              { expectedSessionVersion: state.uc02SessionVersion, expectedTurnId: state.uc02TurnId, question: trimmed },
              { "Idempotency-Key": "ui-turn-" + Date.now() + "-" + reqSeq },
            )
          : await api(
              "POST",
              "/api/uc02/sessions/" + encodeURIComponent(state.uc02SessionId) + "/tasks",
              { expectedSessionVersion: state.uc02SessionVersion, repositoryId: targetRepo, question: trimmed },
              { "Idempotency-Key": "ui-ask-" + Date.now() + "-" + reqSeq },
            );
      if (reqSeq !== state.uc02Seq) return;
      if (opReceipt.taskId) state.uc02TaskId = opReceipt.taskId;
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
        api("GET", "/api/uc02/sessions/" + encodeURIComponent(state.uc02SessionId))
          .then(function (s) { if (typeof s.version === "number") state.uc02SessionVersion = s.version; })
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
    if (state.workflow !== "rag" || (!state.uc02Loading && !state.uc02Result && !state.uc02PendingOpId)) return;
    if (state.uc02LastQuestion) {
      var qBubble = el("div", "msg user");
      qBubble.appendChild(el("div", "msg-head", "Question"));
      qBubble.appendChild(el("div", null, state.uc02LastQuestion));
      hero.appendChild(qBubble);
    }
    var card = el("div", "msg");
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Ask Codebase (UC-02)" + (state.uc02SessionId ? " • " + String(state.uc02SessionId).slice(0, 14) : "")));
    if (state.uc02Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Searching repository spans and verifying citations..."));
      hero.appendChild(card);
      return;
    }
    var res = state.uc02Result || {};
    var pending = res.status === "queued" || res.status === "running" || Boolean(state.uc02PendingOpId);
    head.appendChild(el("span", "pill " + (res.status === "completed" ? "ok" : "warn"), res.status || "pending"));
    if (pending && state.uc02PendingOpId) {
      var refBtn = el("button", "btn sm", "Refresh Answer");
      refBtn.type = "button";
      refBtn.addEventListener("click", refreshUc02Pending);
      head.appendChild(refBtn);
    }
    card.appendChild(head);
    if (res.answer) {
      card.appendChild(el("div", "msg-title", "Answer"));
      renderRichText(card, String(res.answer));
    }
    var cites = Array.isArray(res.citations) ? res.citations : (Array.isArray(res.evidence) ? res.evidence : (Array.isArray(res.sources) ? res.sources : []));
    if (cites.length) {
      card.appendChild(el("div", "section-label", "Verified Citations (" + cites.length + ")"));
      cites.forEach(function (c) {
        var filePath = c.file || c.path || "";
        var lineNum = Number(c.startLine || c.line || 0);
        var cCard = el("div", "citation-card" + (filePath ? " clickable" : ""));
        var loc = (filePath || "file") + (c.startLine ? ":" + c.startLine + (c.endLine ? "-" + c.endLine : "") : (c.line ? ":" + c.line : ""));
        cCard.appendChild(el("div", "mono", loc));
        if (c.symbol || c.excerpt || c.snippet) {
          cCard.appendChild(el("div", "crumb", c.symbol || c.excerpt || c.snippet));
        }
        if (filePath) {
          cCard.title = "Open " + loc + " in Files preview";
          cCard.addEventListener("click", function () { previewFile(filePath, lineNum); });
        }
        card.appendChild(cCard);
      });
    }
    renderRawJsonToggle(card, "Raw Response JSON", res);
    hero.appendChild(card);
  }

  async function triageIssue(issueText) {
    var trimmed = (issueText || "").trim();
    if (!trimmed || state.uc01Loading) return;
    var reqSeq = ++state.uc01Seq;
    state.error = null;
    state.previewMsg = null;
    state.uc01Loading = true;
    state.uc01Result = null;
    state.uc01LastIssue = trimmed;
    renderAll();
    try {
      var active = activeRepoName();
      var targetRepo = state.repositoryIds.indexOf(active) !== -1 ? active : state.repositoryIds[0];
      var lines = trimmed.split("\n");
      var payload = {
        idempotencyKey: "ui-triage-" + Date.now() + "-" + reqSeq,
        issue: {
          title: lines[0].slice(0, 120),
          body: trimmed,
        },
      };
      if (targetRepo) payload.repositoryId = targetRepo;
      var res = await api("POST", "/api/uc01/triage", payload);
      if (reqSeq !== state.uc01Seq) return;
      state.uc01Result = res;
      recordUcHistory("triage", lines[0], res);
      setStatus("Triaged", "ok");
    } catch (err) {
      if (reqSeq !== state.uc01Seq) return;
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
      if (reqSeq === state.uc01Seq) {
        state.uc01Loading = false;
        renderAll();
      }
    }
  }

  function renderUc01Section(hero) {
    if (state.workflow !== "triage" || (!state.uc01Loading && !state.uc01Result)) return;
    if (state.uc01LastIssue) {
      var uBubble = el("div", "msg user");
      uBubble.appendChild(el("div", "msg-head", "Submitted Issue"));
      uBubble.appendChild(el("div", null, state.uc01LastIssue));
      hero.appendChild(uBubble);
    }
    var card = el("div", "msg");
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Issue Triage Assessment (UC-01)"));
    if (state.uc01Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Evaluating issue clarity and reproduction evidence..."));
      hero.appendChild(card);
      return;
    }
    var res = state.uc01Result || {};
    var statusVal = res.status || res.outcome || "assessed";
    head.appendChild(el("span", "pill " + (statusVal === "completed" || statusVal === "ready-for-agent" ? "ok" : "warn"), statusVal));
    card.appendChild(head);

    var labels = Array.isArray(res.labels) ? res.labels : (Array.isArray(res.recommendedLabels) ? res.recommendedLabels : (Array.isArray(res.suggestedLabels) ? res.suggestedLabels : []));
    if (labels.length) {
      var tagRow = el("div", "tag-row");
      labels.forEach(function (lbl) {
        tagRow.appendChild(el("span", "pill info", String(lbl)));
      });
      card.appendChild(tagRow);
    }

    var grid = el("div", "kv-grid");
    if (res.triageId || res.id) grid.appendChild(kvItem("Triage ID", String(res.triageId || res.id)));
    if (res.clarity || res.clarityScore !== undefined) grid.appendChild(kvItem("Clarity", String(res.clarity || res.clarityScore)));
    if (res.decision || res.recommendation) grid.appendChild(kvItem("Decision", String(res.decision || res.recommendation)));
    if (grid.childNodes.length) card.appendChild(grid);

    var summary = res.summary || res.rationale || res.reason;
    if (summary) {
      card.appendChild(el("div", "msg-title", "Assessment Summary"));
      renderRichText(card, String(summary));
    }

    var missing = Array.isArray(res.missingInfo) ? res.missingInfo : (Array.isArray(res.questions) ? res.questions : []);
    if (missing.length) {
      card.appendChild(el("div", "msg-title", "Missing Information / Questions"));
      var ul = document.createElement("ul");
      missing.forEach(function (q) {
        ul.appendChild(el("li", null, typeof q === "string" ? q : (q.text || q.prompt || JSON.stringify(q))));
      });
      card.appendChild(ul);
    }

    renderRawJsonToggle(card, "Raw Triage JSON", res);
    hero.appendChild(card);
  }

  function hasActiveUcResult() {
    return (
      (state.workflow === "review" && (state.reviewLoading || Boolean(state.reviewResult))) ||
      (state.workflow === "triage" && (state.uc01Loading || Boolean(state.uc01Result))) ||
      (state.workflow === "rag" && (state.uc02Loading || Boolean(state.uc02Result) || Boolean(state.uc02PendingOpId))) ||
      (state.workflow === "recovery" && Boolean(state.uc04Status))
    );
  }
`;

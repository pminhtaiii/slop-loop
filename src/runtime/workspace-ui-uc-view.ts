/**
 * UC-06 (Review Code) & UC-04 (Durable Store & Recovery) view rendering fragment
 * for Coding Agent Studio. Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_UC_VIEW_SCRIPT = String.raw`
  function renderUc06Section(hero) {
    if (state.workflow !== "review" || (!state.reviewLoading && !state.reviewResult)) return;
    if (state.reviewLoading) {
      var loadingCard = el("div", "msg");
      loadingCard.style.textAlign = "left";
      loadingCard.appendChild(el("div", "msg-head", "Code Reviewer"));
      loadingCard.appendChild(el("div", "msg-title", "Checking admitted review availability..."));
      hero.appendChild(loadingCard);
      return;
    }
    var rr = state.reviewResult;
    var summaryCard = el("div", "msg");
    summaryCard.style.textAlign = "left";
    var headRow = el("div", "msg-head");
    headRow.appendChild(el("span", null, "Code Review • " + (rr.source || "git diff") + " • " + (rr.evidenceTier || "live")));
    headRow.appendChild(el("span", "pill " + (rr.status === "accepted" ? "ok" : "warn"), rr.status || "unknown"));
    summaryCard.appendChild(headRow);
    summaryCard.appendChild(el("div", "msg-title", "Model: " + (rr.model || "unknown") + " • Findings: " + ((rr.findings && rr.findings.length) || 0)));
    if (rr.usage) {
      summaryCard.appendChild(el("div", "crumb mono", "tokens: " + (rr.usage.billableTokens || rr.usage.totalTokens || 0) + " • observationDigest: " + String(rr.observationDigest || "").slice(0, 18) + "..."));
    }
    if (rr.persistence && rr.persistence.ack) {
      summaryCard.appendChild(el("div", "crumb mono", "Saved checkpoint: " + rr.persistence.ack.receiptId + " (v" + rr.persistence.ack.storeRecordVersion + ")"));
    }
    hero.appendChild(summaryCard);

    var findings = Array.isArray(rr.findings) ? rr.findings : [];
    if (!findings.length) {
      var okCard = el("div", "msg");
      okCard.style.textAlign = "left";
      okCard.appendChild(el("div", "msg-title", "No issues found (accepted)."));
      hero.appendChild(okCard);
      return;
    }
    findings.forEach(function (f) {
      var fCard = el("div", "msg");
      fCard.style.textAlign = "left";
      var fHead = el("div", "msg-head");
      fHead.appendChild(el("span", "mono", (f.file || "unknown") + ":" + (f.line || 1) + " (" + (f.side || "new") + ")"));
      fHead.appendChild(el("span", "pill " + (f.severity === "error" ? "err" : "warn"), f.severity || "info"));
      fCard.appendChild(fHead);
      fCard.appendChild(el("div", null, f.message || ""));
      hero.appendChild(fCard);
    });
  }

  function renderUc04Section(hero) {
    if (state.workflow !== "recovery") return;
    var recCard = el("div", "msg");
    recCard.style.textAlign = "left";
    var recHead = el("div", "msg-head");
    recHead.appendChild(el("span", null, "Local Tasks & Saved Reviews"));
    var refBtn = el("button", "btn sm primary", "Refresh");
    refBtn.type = "button";
    refBtn.addEventListener("click", loadUc04Status);
    recHead.appendChild(refBtn);
    recCard.appendChild(recHead);

    if (!state.uc04Status) {
      recCard.appendChild(el("div", "crumb", "Loading store status..."));
    } else {
      var st = state.uc04Status;
      recCard.appendChild(el("div", "crumb", "Local workspace controls do not operate on console experiments. Recovering an observation grants no execution authority."));
      recCard.appendChild(el("div", "crumb mono", "storeRoot: " + st.storeRoot + " • reviewEvidence: " + st.reviewEvidenceCount + " • tasks: " + ((st.tasks && st.tasks.length) || 0)));
      var tasks = Array.isArray(st.tasks) ? st.tasks : [];
      tasks.forEach(function (t) {
        var tRow = el("div", "msg");
        tRow.style.marginTop = "8px";
        var tHead = el("div", "msg-head");
        tHead.appendChild(el("span", "mono", t.taskId + " • " + t.status + " (v" + t.stateVersion + ")"));
        var tActs = el("div", "top-actions");
        var pBtn = el("button", "btn sm", "Pause");
        pBtn.type = "button";
        pBtn.disabled = t.status === "paused" || t.status === "completed" || t.status === "failed";
        pBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "pause"); });
        var rBtn = el("button", "btn sm primary", "Resume");
        rBtn.type = "button";
        rBtn.disabled = t.status === "completed" || t.status === "failed";
        rBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "resume"); });
        var cBtn = el("button", "btn sm", "Compact");
        cBtn.type = "button";
        cBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "compact"); });
        tActs.appendChild(pBtn);
        tActs.appendChild(rBtn);
        tActs.appendChild(cBtn);
        tHead.appendChild(tActs);
        tRow.appendChild(tHead);
        tRow.appendChild(el("div", "crumb", "Steps: " + t.completedStepCount + "/" + t.totalStepCount + (t.isDeliberatelyPaused ? " • PAUSED" : "") + " • " + (t.goal || "")));
        recCard.appendChild(tRow);
      });
      var revList = Array.isArray(st.recentReviews) ? st.recentReviews : [];
      revList.forEach(function (r) {
        var rRow = el("div", "msg");
        rRow.style.marginTop = "8px";
        var rHead = el("div", "msg-head");
        rHead.appendChild(el("span", "mono", r.receiptId + " • " + r.status + " (" + r.findingsCount + " findings)"));
        var recBtn = el("button", "btn sm", "Recover from Disk");
        recBtn.type = "button";
        recBtn.addEventListener("click", function () { recoverUc04Review(r); });
        rHead.appendChild(recBtn);
        rRow.appendChild(rHead);
        rRow.appendChild(el("div", "crumb mono", "digest: " + String(r.observationDigest || "").slice(0, 24) + "..."));
        recCard.appendChild(rRow);
      });
    }
    if (state.uc04TaskActionResult) {
      recCard.appendChild(el("div", "msg-title", "Task Action: " + state.uc04TaskActionResult.taskId + " (" + state.uc04TaskActionResult.action + ")"));
      recCard.appendChild(el("pre", "codebox", state.uc04TaskActionResult.output || ""));
    }
    if (state.uc04RecoverResult) {
      recCard.appendChild(el("div", "msg-title", "Recovered Observation (No Model Replay)"));
      recCard.appendChild(el("pre", "codebox", JSON.stringify(state.uc04RecoverResult, null, 2)));
    }
    hero.appendChild(recCard);
  }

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
        state.error = err.message;
        setStatus("Error", "err");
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
      state.error = err.message;
      setStatus("Error", "err");
    } finally {
      if (reqSeq === state.uc02Seq) {
        state.uc02Loading = false;
        renderAll();
      }
    }
  }

  function renderUc02Section(hero) {
    if (state.workflow !== "rag" || (!state.uc02Loading && !state.uc02Result && !state.uc02PendingOpId)) return;
    var card = el("div", "msg");
    card.style.textAlign = "left";
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Ask Codebase (UC-02)" + (state.uc02SessionId ? " • " + String(state.uc02SessionId).slice(0, 14) : "")));
    if (state.uc02Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Querying codebase via /api/uc02..."));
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
      card.appendChild(el("pre", "codebox", String(res.answer)));
    } else {
      card.appendChild(el("pre", "codebox", JSON.stringify(res, null, 2)));
    }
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
      setStatus("Triaged", "ok");
    } catch (err) {
      if (reqSeq !== state.uc01Seq) return;
      state.error = err.message;
      setStatus("Error", "err");
    } finally {
      if (reqSeq === state.uc01Seq) {
        state.uc01Loading = false;
        renderAll();
      }
    }
  }

  function renderUc01Section(hero) {
    if (state.workflow !== "triage" || (!state.uc01Loading && !state.uc01Result)) return;
    var card = el("div", "msg");
    card.style.textAlign = "left";
    var head = el("div", "msg-head");
    head.appendChild(el("span", null, "Issue Triage (UC-01)"));
    if (state.uc01Loading) {
      card.appendChild(head);
      card.appendChild(el("div", "msg-title", "Assessing issue via /api/uc01/triage..."));
      hero.appendChild(card);
      return;
    }
    var res = state.uc01Result || {};
    head.appendChild(el("span", "pill " + (res.status === "completed" ? "ok" : "warn"), res.status || "assessed"));
    card.appendChild(head);
    card.appendChild(el("pre", "codebox", JSON.stringify(res, null, 2)));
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

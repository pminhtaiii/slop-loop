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
`;

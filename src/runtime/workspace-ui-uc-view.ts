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
      loadingCard.appendChild(el("div", "msg-head", "UC-06 Reviewer Agent"));
      loadingCard.appendChild(el("div", "msg-title", "Analyzing diff with real model & persisting to UC-04 store..."));
      hero.appendChild(loadingCard);
      return;
    }
    var rr = state.reviewResult;
    var summaryCard = el("div", "msg");
    summaryCard.style.textAlign = "left";
    var headRow = el("div", "msg-head");
    headRow.appendChild(el("span", null, "UC-06 Review • " + (rr.source || "git diff") + " • " + (rr.evidenceTier || "real-provider")));
    headRow.appendChild(el("span", "pill " + (rr.status === "accepted" ? "ok" : "warn"), rr.status || "unknown"));
    summaryCard.appendChild(headRow);
    summaryCard.appendChild(el("div", "msg-title", "Model: " + (rr.model || "unknown") + " • Findings: " + ((rr.findings && rr.findings.length) || 0)));
    if (rr.usage) {
      summaryCard.appendChild(el("div", "crumb mono", "tokens: " + (rr.usage.billableTokens || rr.usage.totalTokens || 0) + " • observationDigest: " + String(rr.observationDigest || "").slice(0, 18) + "..."));
    }
    if (rr.persistence && rr.persistence.ack) {
      summaryCard.appendChild(el("div", "crumb mono", "UC-04 persisted: " + rr.persistence.ack.receiptId + " (v" + rr.persistence.ack.storeRecordVersion + ")"));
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
    recHead.appendChild(el("span", null, "UC-04 Durable Store"));
    var refBtn = el("button", "btn sm primary", "Refresh");
    refBtn.type = "button";
    refBtn.addEventListener("click", loadUc04Status);
    recHead.appendChild(refBtn);
    recCard.appendChild(recHead);

    if (!state.uc04Status) {
      recCard.appendChild(el("div", "crumb", "Loading store status..."));
    } else {
      var st = state.uc04Status;
      recCard.appendChild(el("div", "crumb mono", "storeRoot: " + st.storeRoot + " • reviewEvidence: " + st.reviewEvidenceCount + " • tasks: " + ((st.tasks && st.tasks.length) || 0)));
      var tasks = Array.isArray(st.tasks) ? st.tasks : [];
      tasks.forEach(function (t) {
        var tRow = el("div", "msg");
        tRow.style.marginTop = "8px";
        tRow.appendChild(el("div", "msg-head", t.taskId + " • " + t.status + " (v" + t.stateVersion + ")"));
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
    if (state.uc04RecoverResult) {
      recCard.appendChild(el("div", "msg-title", "Recovered Observation (No Model Replay)"));
      recCard.appendChild(el("pre", "codebox", JSON.stringify(state.uc04RecoverResult, null, 2)));
    }
    hero.appendChild(recCard);
  }
`;

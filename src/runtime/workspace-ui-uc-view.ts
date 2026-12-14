/**
 * UC-06 (Review Code), UC-04 (Durable Store & Recovery), UC-02 (Ask Codebase),
 * and UC-01 (Triage Issue) structured view rendering fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

import { WORKSPACE_UI_UC01_UC02_SCRIPT } from './workspace-ui-triage-questions.ts';

const WORKSPACE_UI_UC04_UC06_SCRIPT = String.raw`
  function kvItem(label, value) {
    var box = el("div", "kv-item");
    box.appendChild(el("div", "kv-label", label));
    box.appendChild(el("div", "kv-value", value));
    return box;
  }

  function renderUc06Section(hero) {
    var hist = state.selectedUcHistory && state.selectedUcHistory.workflow === "review" ? state.selectedUcHistory : null;
    if (state.workflow !== "review" || (!hist && !state.reviewLoading && !state.reviewResult)) return;
    if (!hist && state.reviewLoading) {
      var loadingCard = el("div", "msg");
      loadingCard.appendChild(el("div", "msg-head", "Code Reviewer"));
      loadingCard.appendChild(el("div", "msg-title", "Running admitted review check..."));
      hero.appendChild(loadingCard);
      return;
    }
    var rr = hist ? hist.data : state.reviewResult;
    var findings = Array.isArray(rr.findings) ? rr.findings : [];
    var summaryCard = el("div", "msg");
    var headRow = el("div", "msg-head");
    headRow.appendChild(el("span", null, "Code Review • " + (rr.source || "git diff") + " • " + (rr.evidenceTier || "live")));
    headRow.appendChild(el("span", "pill " + (rr.status === "accepted" ? "ok" : "warn"), rr.status || "unknown"));
    summaryCard.appendChild(headRow);
    summaryCard.appendChild(el("div", "msg-title", rr.status === "accepted" ? "Review Accepted" : "Review Findings Summary"));

    var grid = el("div", "kv-grid");
    grid.appendChild(kvItem("Model", rr.model || "unknown"));
    grid.appendChild(kvItem("Findings", String(findings.length)));
    if (rr.usage) {
      grid.appendChild(kvItem("Tokens", String(rr.usage.billableTokens || rr.usage.totalTokens || 0)));
    }
    if (rr.persistence && rr.persistence.ack) {
      grid.appendChild(kvItem("Checkpoint", rr.persistence.ack.receiptId + " (v" + rr.persistence.ack.storeRecordVersion + ")"));
    }
    summaryCard.appendChild(grid);
    if (rr.observationDigest) {
      var dig = el("div", "crumb mono", "digest: " + String(rr.observationDigest).slice(0, 20) + "...");
      dig.style.opacity = "0.7";
      dig.style.fontSize = "11px";
      summaryCard.appendChild(dig);
    }
    renderRawJsonToggle(summaryCard, "Raw Review Payload", rr);
    hero.appendChild(summaryCard);

    if (!findings.length) {
      var okCard = el("div", "msg");
      okCard.appendChild(el("div", "msg-title", "No blocking findings reported."));
      hero.appendChild(okCard);
      return;
    }
    findings.forEach(function (f) {
      var fCard = el("div", "msg");
      var fHead = el("div", "msg-head");
      var locText = (f.file || "unknown") + ":" + (f.line || 1) + " (" + (f.side || "new") + ")";
      if (f.file) {
        var locBtn = el("button", "hist-act mono", locText);
        locBtn.type = "button";
        locBtn.title = "Open in Files preview";
        locBtn.addEventListener("click", function () { previewFile(f.file, Number(f.line || 1)); });
        fHead.appendChild(locBtn);
      } else {
        fHead.appendChild(el("span", "mono", locText));
      }
      var fRight = el("div", "top-actions");
      fRight.appendChild(makeCopyBtn((f.file ? locText + " — " : "") + (f.message || ""), "Copy"));
      fRight.appendChild(el("span", "pill " + (f.severity === "error" ? "err" : "warn"), f.severity || "info"));
      fHead.appendChild(fRight);
      fCard.appendChild(fHead);
      renderRichText(fCard, f.message || "");
      hero.appendChild(fCard);
    });
  }

  function renderUc04Section(hero) {
    if (state.workflow !== "recovery") return;
    var recCard = el("div", "msg");
    var recHead = el("div", "msg-head");
    recHead.appendChild(el("span", null, "Workspace Durable Store"));
    var refBtn = el("button", "btn sm primary", "Refresh");
    refBtn.type = "button";
    refBtn.addEventListener("click", loadUc04Status);
    recHead.appendChild(refBtn);
    recCard.appendChild(recHead);

    if (!state.uc04Status) {
      recCard.appendChild(el("div", "crumb", "Loading local store status..."));
    } else {
      var st = state.uc04Status;
      var tasks = Array.isArray(st.tasks) ? st.tasks : [];
      var revList = Array.isArray(st.recentReviews) ? st.recentReviews : [];

      var stats = el("div", "kv-grid");
      stats.appendChild(kvItem("Local Tasks", String(tasks.length)));
      stats.appendChild(kvItem("Saved Reviews", String(st.reviewEvidenceCount || 0)));
      recCard.appendChild(stats);

      if (!tasks.length && !revList.length) {
        recCard.appendChild(el("div", "crumb", "No saved tasks or review observations found in this workspace."));
      }

      tasks.forEach(function (t) {
        var tRow = el("div", "msg");
        tRow.style.marginTop = "10px";
        var tHead = el("div", "msg-head");
        var leftMeta = el("div", "top-actions");
        leftMeta.appendChild(el("span", "mono", t.taskId));
        var stTone = t.status === "completed" ? "ok" : (t.status === "failed" ? "err" : (t.status === "paused" || t.isDeliberatelyPaused ? "warn" : "info"));
        leftMeta.appendChild(el("span", "pill " + stTone, t.status + " (v" + t.stateVersion + ")"));
        tHead.appendChild(leftMeta);

        var tActs = el("div", "top-actions");
        var isPaused = t.status === "paused" || Boolean(t.isDeliberatelyPaused);
        var isDone = t.status === "completed" || t.status === "failed";
        var pBtn = el("button", "btn sm" + (!isPaused && !isDone ? " primary" : ""), "Pause");
        pBtn.type = "button";
        pBtn.disabled = isPaused || isDone;
        pBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "pause"); });
        var rBtn = el("button", "btn sm" + (isPaused && !isDone ? " primary" : ""), "Resume");
        rBtn.type = "button";
        rBtn.disabled = !isPaused || isDone;
        rBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "resume"); });
        var cBtn = el("button", "btn sm", "Compact");
        cBtn.type = "button";
        cBtn.addEventListener("click", function () { runUc04TaskAction(t.taskId, "compact"); });
        tActs.appendChild(pBtn);
        tActs.appendChild(rBtn);
        tActs.appendChild(cBtn);
        tHead.appendChild(tActs);
        tRow.appendChild(tHead);

        if (t.goal) tRow.appendChild(el("div", "msg-title", t.goal));
        tRow.appendChild(el("div", "crumb", "Progress: " + t.completedStepCount + "/" + t.totalStepCount + " steps" + (t.isDeliberatelyPaused ? " • Paused" : "")));
        recCard.appendChild(tRow);
      });

      revList.forEach(function (r) {
        var rRow = el("div", "msg");
        rRow.style.marginTop = "10px";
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
      var actBox = el("div", "msg notice-info");
      actBox.style.marginTop = "10px";
      var actHead = el("div", "msg-head");
      actHead.appendChild(el("span", "msg-title", "Task Action: " + state.uc04TaskActionResult.taskId + " (" + state.uc04TaskActionResult.action + ")"));
      var actClose = el("button", "btn sm", "Close");
      actClose.type = "button";
      actClose.addEventListener("click", function () { state.uc04TaskActionResult = null; renderAll(); });
      actHead.appendChild(actClose);
      actBox.appendChild(actHead);
      var rawOut = String(state.uc04TaskActionResult.output || "Completed.");
      var cleanOut = rawOut.replace(/\(Reason:\s*\{[^}]*"mode"\s*:\s*"([^"]+)"[^}]*\}\)/g, "(Reason: $1)");
      renderRichText(actBox, cleanOut);
      recCard.appendChild(actBox);
    }

    if (state.uc04RecoverResult) {
      var recRes = state.uc04RecoverResult;
      var recBox = el("div", "msg notice-info");
      recBox.style.marginTop = "10px";
      var recResHead = el("div", "msg-head");
      recResHead.appendChild(el("span", null, "Recovered Observation (No Model Replay)"));
      recResHead.appendChild(el("span", "pill " + (recRes.outcome === "found" ? "ok" : "warn"), recRes.outcome || "recovered"));
      recBox.appendChild(recResHead);
      var recGrid = el("div", "kv-grid");
      if (recRes.ack && recRes.ack.receiptId) recGrid.appendChild(kvItem("Receipt", recRes.ack.receiptId));
      if (recRes.observation && recRes.observation.status) recGrid.appendChild(kvItem("Verdict", recRes.observation.status));
      if (recRes.observation && recRes.observation.evidenceTier) recGrid.appendChild(kvItem("Tier", recRes.observation.evidenceTier));
      recGrid.appendChild(kvItem("Authority Granted", "false (inspection only)"));
      recBox.appendChild(recGrid);
      renderRawJsonToggle(recBox, "Raw Recovered Record", recRes);
      recCard.appendChild(recBox);
    }
    hero.appendChild(recCard);
  }
`;

export const WORKSPACE_UI_UC_VIEW_SCRIPT = `${WORKSPACE_UI_UC04_UC06_SCRIPT}\n${WORKSPACE_UI_UC01_UC02_SCRIPT}`;

/**
 * View rendering & DOM event bindings script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

import { WORKSPACE_UI_EVENTS_SCRIPT } from './workspace-ui-events.ts';

const WORKSPACE_UI_FEED_SCRIPT = String.raw`
  function renderHero(feed) {
    var wf = WF_INFO[state.workflow] || WF_INFO.fix;
    var hero = el("div", "hero");
    hero.appendChild(el("h1", "hero-title", wf.title));
    hero.appendChild(el("p", "hero-sub", wf.sub));

    renderUc06Section(hero);
    renderUc04Section(hero);
    renderUc02Section(hero);
    renderUc01Section(hero);

    if (state.previewMsg) {
      var pCard = el("div", "msg");
      pCard.appendChild(el("div", "msg-head", state.previewMsg.head));
      pCard.appendChild(el("div", "msg-title", state.previewMsg.title));
      renderRichText(pCard, state.previewMsg.body);
      hero.appendChild(pCard);
    }
    feed.appendChild(hero);
  }

  function renderErrorCard(feed) {
    if (!state.error) return;
    var errCard = el("div", "msg error");
    var eHead = el("div", "msg-head");
    eHead.appendChild(el("span", "pill err", "Request Notice"));
    var closeErr = el("button", "hist-act", "Dismiss");
    closeErr.type = "button";
    closeErr.addEventListener("click", function () {
      state.error = null;
      renderFeed();
    });
    eHead.appendChild(closeErr);
    errCard.appendChild(eHead);
    errCard.appendChild(el("div", null, state.error));
    feed.appendChild(errCard);
  }

  function renderFeed() {
    var feed = byId("chat-feed");
    var center = byId("center-pane");
    var crumb = byId("active-crumb");
    if (!feed) return;
    clear(feed);
    var run = activeRun();
    var id = runIdOf(run);
    var isEmpty = !run && !hasActiveUcResult() && !state.previewMsg;
    if (center) center.classList.toggle("is-empty", isEmpty);
    if (crumb) {
      crumb.textContent = run ? (id.slice(0, 14) + " • " + (run.status || "active")) : "";
      crumb.classList.toggle("hidden", !run);
    }

    renderErrorCard(feed);

    if (!run) {
      renderHero(feed);
      renderQuickPrompts(!hasActiveUcResult());
      return;
    }

    renderQuickPrompts(false);

    var userMsg = el("div", "msg user");
    userMsg.appendChild(el("div", "msg-head", "Request"));
    var reqText = run._sourceLabel || (run.bindings && run.bindings[0] ? "Sample Case: " + run.bindings[0].caseId : id);
    userMsg.appendChild(el("div", null, reqText));
    feed.appendChild(userMsg);

    var milestones = Array.isArray(run.milestones) ? run.milestones : [];
    if (!milestones.length) {
      var waitCard = el("div", "msg");
      waitCard.appendChild(el("div", "msg-title", "Status: " + (run.status || "running")));
      waitCard.appendChild(el("div", "crumb", "Waiting for execution steps..."));
      feed.appendChild(waitCard);
    } else {
      var tl = el("div", "timeline");
      milestones.forEach(function (m, i) {
        var stepWrap = el("div", "timeline-step");
        var dotCls = "timeline-dot" + (m.outcome === "failed" || m.outcome === "error" ? " err" : (m.outcome === "waiting" ? " warn" : ""));
        stepWrap.appendChild(el("span", dotCls));
        var card = el("div", "msg");
        var head = el("div", "msg-head");
        head.appendChild(el("span", null, "Step " + (i + 1) + " • " + (m.stage || m.outcome || "step")));
        head.appendChild(el("span", "mono", m.timestamp || m.at || ""));
        card.appendChild(head);
        card.appendChild(el("div", "msg-title", m.label || m.message || m.summary || m.outcome || "Completed step"));
        if (m.detail || m.evidence) {
          var txtDetail = typeof m.detail === "string" ? m.detail : JSON.stringify(m.detail || m.evidence, null, 2);
          if (txtDetail.indexOf("\n+") !== -1 || txtDetail.indexOf("\n-") !== -1 || txtDetail.indexOf("@@") !== -1) {
            renderDiffBox(card, txtDetail);
          } else {
            card.appendChild(makeCodeBlock(txtDetail, "output"));
          }
        }
        var artIds = Array.isArray(m.artifactRefs) ? m.artifactRefs : (m.artifactId ? [m.artifactId] : []);
        if (artIds.length) {
          var artRow = el("div", "top-actions");
          artRow.style.marginTop = "8px";
          artIds.forEach(function (aid) {
            var aBtn = el("button", "btn sm", "Inspect Artifact: " + String(aid).slice(0, 12));
            aBtn.type = "button";
            aBtn.addEventListener("click", function () { inspectArtifact(String(aid)); });
            artRow.appendChild(aBtn);
          });
          card.appendChild(artRow);
          artIds.forEach(function (aid) {
            var ap = state.artifactPreviews[String(aid)];
            if (ap) {
              if (ap.loading) card.appendChild(el("div", "crumb", "Loading artifact..."));
              else if (ap.error) card.appendChild(el("div", "crumb", "Artifact error: " + ap.error));
              else card.appendChild(makeCodeBlock(ap.text, "artifact"));
            }
          });
        }
        stepWrap.appendChild(card);
        tl.appendChild(stepWrap);
      });
      feed.appendChild(tl);
    }

    if (run.status === "waiting-approval") {
      var app = run._approval || {};
      var presentation = app.presentation || app;
      var binding = app.binding || {};
      var control = app.control || {};
      var appCard = el("div", "msg approval");
      appCard.appendChild(el("div", "msg-head", control.mode === "rejected" ? "Rejected — waiting for your direction" : "Approval Required"));
      if (presentation.elements) {
        var elements = presentation.elements;
        [["Action", "action"], ["Reason", "necessity"], ["Targets", "targets"], ["Consequences", "consequences"], ["Verification", "verificationStatus"]].forEach(function (field) {
          var value = elements[field[1]];
          if (value) appCard.appendChild(el("p", null, field[0] + ": " + (Array.isArray(value) ? value.join(", ") : value)));
        });
      } else if (control.mode !== "rejected") {
        appCard.appendChild(el("div", "msg-title", "Action: " + (binding.actionKind || app.actionKind || "unavailable")));
        var diffText = app.diff || app.patch || (typeof app.summary === "string" ? app.summary : (app.plan ? JSON.stringify(app.plan, null, 2) : ""));
        if (diffText) renderDiffBox(appCard, diffText);
      }
      if (presentation.presentationDigest) appCard.appendChild(el("div", "crumb mono", "digest: " + presentation.presentationDigest));
      var inspection = app.inspection;
      var inspectable = inspection && inspection.presentationDigest === presentation.presentationDigest && Array.isArray(inspection.pages) &&
        inspection.pages.length > 0 && inspection.pages.length === (presentation.page && presentation.page.pageCount) &&
        inspection.pages.every(function (page) { return typeof page === "string"; });
      if (inspectable) {
        var details = el("details");
        details.appendChild(el("summary", null, "Inspect exact action"));
        details.appendChild(el("pre", "codebox", inspection.pages.join("")));
        appCard.appendChild(details);
      }
      var row = el("div", "top-actions");
      row.style.marginTop = "10px";
      if (control.mode === "rejected") {
        var feedback = el("textarea", "field-input");
        feedback.placeholder = "Optional instructions for revising this task";
        feedback.setAttribute("aria-label", "Revision instructions");
        appCard.appendChild(feedback);
        ["resume", "revise"].forEach(function (kind) {
          var directionBtn = el("button", "btn", kind === "resume" ? "Resume task" : "Revise task");
          directionBtn.type = "button";
          directionBtn.addEventListener("click", function () {
            resumeAndContinue(run, undefined, kind, feedback.value.trim()).catch(function (err) {
              state.error = formatFriendlyError(err);
              renderAll();
            });
          });
          row.appendChild(directionBtn);
        });
      } else if (binding.status === "approved" || app.status === "approved" || control.mode === "runnable") {
        var contBtn = el("button", "btn primary", "Resume & Continue");
        contBtn.type = "button";
        contBtn.addEventListener("click", function () {
          resumeAndContinue(run, undefined, "resume").catch(function (err) {
            state.error = formatFriendlyError(err);
            renderAll();
          });
        });
        row.appendChild(contBtn);
      } else {
        var yesBtn = el("button", "btn primary", "Approve Action");
        yesBtn.type = "button";
        yesBtn.disabled = !inspectable || !presentation.presentationDigest || !(presentation.requestVersion || app.presentationVersion || app.version);
        yesBtn.addEventListener("click", function () { submitDecision(run, "approved"); });
        var noBtn = el("button", "btn danger", "Reject");
        noBtn.type = "button";
        noBtn.disabled = yesBtn.disabled;
        noBtn.addEventListener("click", function () { submitDecision(run, "rejected"); });
        row.appendChild(yesBtn);
        row.appendChild(noBtn);
      }
      appCard.appendChild(row);
      feed.appendChild(appCard);
    }

    if (run.status === "waiting-info") {
      var qCard = el("div", "msg approval");
      qCard.appendChild(el("div", "msg-head", "Clarification Needed"));
      var promptText = (run.workflowClarification && run.workflowClarification.questions && run.workflowClarification.questions[0] && run.workflowClarification.questions[0].text) || "Provide clarification";
      qCard.appendChild(el("div", "msg-title", promptText));
      var inp = el("input", "field-input");
      inp.placeholder = "Type your answer...";
      inp.style.marginTop = "8px";
      var sendBtn = el("button", "btn primary sm", "Submit Answer");
      sendBtn.type = "button";
      sendBtn.style.marginTop = "8px";
      sendBtn.addEventListener("click", function () {
        if (inp.value.trim()) submitAnswer(run, inp.value.trim());
      });
      qCard.appendChild(inp);
      qCard.appendChild(sendBtn);
      feed.appendChild(qCard);
    }

    if (run.workflowReport) {
      var repCard = el("div", "msg");
      var repHead = el("div", "msg-head");
      repHead.appendChild(el("span", null, "Final Evaluation Report"));
      var expRow = el("div", "top-actions");
      var mdBtn = el("button", "btn sm", "Export .md");
      mdBtn.type = "button";
      mdBtn.addEventListener("click", function () { exportReportMd(run); });
      var jsonBtn = el("button", "btn sm", "Export .json");
      jsonBtn.type = "button";
      jsonBtn.addEventListener("click", function () {
        downloadFile("slop-loop-" + id.slice(0, 12) + ".json", JSON.stringify(run, null, 2), "application/json;charset=utf-8");
      });
      expRow.appendChild(mdBtn);
      expRow.appendChild(jsonBtn);
      repHead.appendChild(expRow);
      repCard.appendChild(repHead);

      var rpt = run.workflowReport;
      var outcome = rpt.outcome || run.status || "unknown";
      var rptHeadTitle = el("div", "top-actions");
      rptHeadTitle.appendChild(el("span", "msg-title", "Outcome"));
      rptHeadTitle.appendChild(el("span", "pill " + (outcome === "completed" || outcome === "passed" ? "ok" : "warn"), String(outcome)));
      repCard.appendChild(rptHeadTitle);

      var rGrid = el("div", "kv-grid");
      rGrid.appendChild(kvItem("Model", String(run.model || state.modelName || "Controlled")));
      rGrid.appendChild(kvItem("Steps", String(milestones.length)));
      if (run.usage) {
        rGrid.appendChild(kvItem("Tokens", String(run.usage.tokensConsumed || 0)));
        rGrid.appendChild(kvItem("Cost", "$" + Number(run.usage.costUsd || 0).toFixed(5)));
      }
      repCard.appendChild(rGrid);
      if (rpt.summary) {
        renderRichText(repCard, String(rpt.summary));
      }
      renderRawJsonToggle(repCard, "Raw Evaluation Report JSON", rpt);
      feed.appendChild(repCard);
    }
  }

  function renderComposer() {
    var wf = WF_INFO[state.workflow] || WF_INFO.fix;
    var promptEl = byId("main-prompt");
    var cmdRow = byId("bug-cmd-row");
    var rangeRow = byId("review-range-row");
    var btn = byId("btn-send");
    var composerEl = document.querySelector(".composer");
    if (composerEl) composerEl.classList.toggle("hidden", state.workflow === "recovery");
    if (promptEl) {
      promptEl.placeholder = wf.placeholder;
      if (promptEl.value !== (state.drafts[state.workflow] || "")) {
        promptEl.value = state.drafts[state.workflow] || "";
      }
    }
    if (cmdRow) cmdRow.classList.toggle("hidden", state.workflow !== "fix" || !state.bugOptionsOpen);
    var optBtn = byId("btn-bug-options");
    if (optBtn) {
      optBtn.classList.toggle("hidden", state.workflow !== "fix");
      optBtn.classList.toggle("ok", state.bugOptionsOpen);
    }
    if (rangeRow) rangeRow.classList.toggle("hidden", state.workflow !== "review");
    if (btn) {
      clear(btn);
      btn.appendChild(el("span", null, wf.btn));
      var isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform || "");
      btn.appendChild(el("span", "kbd-hint", isMac ? "⌘↵" : "Ctrl+↵"));
    }

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var i = 0; i < wfBtns.length; i++) {
      wfBtns[i].classList.toggle("active", wfBtns[i].getAttribute("data-wf") === state.workflow);
    }
  }

  var autoCollapsedOnMobile = false;
  var lastIsMobile = typeof window !== "undefined" ? window.innerWidth <= 960 : false;

  function syncDrawerBackdrop() {
    var shell = byId("app-shell");
    var backdrop = byId("drawer-backdrop");
    var isMobile = typeof window !== "undefined" && window.innerWidth <= 960;
    if (shell) {
      if (isMobile && !lastIsMobile && !shell.classList.contains("sidebar-collapsed")) {
        shell.classList.add("sidebar-collapsed");
        autoCollapsedOnMobile = true;
      } else if (!isMobile && autoCollapsedOnMobile) {
        shell.classList.remove("sidebar-collapsed");
        autoCollapsedOnMobile = false;
      }
    }
    lastIsMobile = isMobile;
    if (!backdrop) return;
    var sidebarOpen = shell && !shell.classList.contains("sidebar-collapsed");
    backdrop.classList.toggle("open", isMobile && (sidebarOpen || state.inspectorOpen));
  }

  function renderRightPane() {
    var shell = byId("app-shell");
    var pane = byId("right-pane");
    var toggleBtn = byId("btn-toggle-telemetry");
    var modal = byId("token-modal");
    var themeModal = byId("theme-modal");
    var showInspector = Boolean(state.inspectorOpen);
    if (shell) shell.classList.toggle("with-inspector", showInspector);
    if (pane) pane.classList.toggle("hidden", !showInspector);
    if (toggleBtn) toggleBtn.classList.toggle("primary", showInspector);
    if (modal) modal.classList.toggle("hidden", !state.tokenOpen);
    var stHelp = byId("standalone-help");
    if (stHelp) stHelp.classList.toggle("hidden", state.hostMode !== "standalone");
    if (themeModal) themeModal.classList.toggle("hidden", !state.themeOpen);
    syncDrawerBackdrop();

    var metricsBox = byId("tab-metrics");
    var filesBox = byId("tab-files");
    var compareBox = byId("tab-compare");
    var tMetrics = byId("tab-btn-metrics");
    var tFiles = byId("tab-btn-files");
    var tCompare = byId("tab-btn-compare");
    if (metricsBox) metricsBox.classList.toggle("hidden", state.rightTab !== "metrics");
    if (filesBox) filesBox.classList.toggle("hidden", state.rightTab !== "files");
    if (compareBox) compareBox.classList.toggle("hidden", state.rightTab !== "compare");
    if (tMetrics) tMetrics.classList.toggle("primary", state.rightTab === "metrics");
    if (tFiles) tFiles.classList.toggle("primary", state.rightTab === "files");
    if (tCompare) tCompare.classList.toggle("primary", state.rightTab === "compare");
    if (state.rightTab === "files") renderFilesTab();

    var total = state.runs.length;
    var passed = state.runs.filter(function (r) { return r.status === "completed"; }).length;
    var blocked = state.runs.filter(function (r) {
      return r.status === "waiting-approval" || r.status === "waiting-info" || r.status === "failed";
    }).length;
    var rate = total ? Math.round((passed / total) * 100) + "%" : "—";
    var totalTokens = state.runs.reduce(function (acc, r) {
      return acc + (r.usage && typeof r.usage.tokensConsumed === "number" ? r.usage.tokensConsumed : 0);
    }, 0);
    var totalCost = state.runs.reduce(function (acc, r) {
      return acc + (r.usage && typeof r.usage.costUsd === "number" ? r.usage.costUsd : 0);
    }, 0);

    var mTotal = byId("m-runs");
    var mPassPct = byId("m-pass-pct");
    var mPassBar = byId("m-pass-bar");
    var mModel = byId("m-model");
    var mTokens = byId("m-tokens");
    var mCost = byId("m-cost");
    var mLatency = byId("m-latency");
    var mApprovals = byId("m-approvals");
    var active = activeRun();
    var pctNum = total ? Math.round((passed / total) * 100) : 0;
    if (mTotal) mTotal.textContent = total + " (" + rate + ")";
    if (mPassPct) mPassPct.textContent = rate;
    if (mPassBar) mPassBar.style.width = pctNum + "%";
    if (mModel) mModel.textContent = (active && active.model) || state.modelName || "Controlled";
    if (mTokens) mTokens.textContent = String(totalTokens);
    if (mCost) mCost.textContent = "$" + totalCost.toFixed(5);
    var durations = state.runs
      .map(function (r) { return typeof r._latencyMs === "number" ? r._latencyMs : (r.usage && typeof r.usage.durationMs === "number" ? r.usage.durationMs : null); })
      .filter(function (v) { return v !== null; })
      .sort(function (a, b) { return a - b; });
    var p95Text = "—";
    if (durations.length) {
      var idx = Math.min(durations.length - 1, Math.floor(durations.length * 0.95));
      var ms = durations[idx];
      p95Text = ms >= 1000 ? (ms / 1000).toFixed(2) + "s" : ms + "ms";
    }
    if (mLatency) mLatency.textContent = p95Text;
    if (mApprovals) mApprovals.textContent = String(blocked);

    var failCounts = {};
    state.runs.forEach(function (r) {
      if (!Array.isArray(r.milestones)) return;
      r.milestones.forEach(function (m) {
        if (m && m.outcome === "failure") {
          var key = m.node || m.kind || "unknown";
          failCounts[key] = (failCounts[key] || 0) + 1;
        }
      });
    });
    var topTool = "None";
    var topCount = 0;
    Object.keys(failCounts).forEach(function (k) {
      if (failCounts[k] > topCount) {
        topTool = k;
        topCount = failCounts[k];
      }
    });
    var mFailingTool = byId("m-failing-tool");
    if (mFailingTool) mFailingTool.textContent = topCount > 0 ? topTool + " (" + topCount + ")" : "None (0)";

    var baseSel = byId("cmp-base");
    var candSel = byId("cmp-cand");
    if (baseSel && candSel) {
      var prevB = baseSel.value;
      var prevC = candSel.value;
      clear(baseSel);
      clear(candSel);
      state.runs.forEach(function (r) {
        var id = runIdOf(r);
        var o1 = document.createElement("option");
        o1.value = id;
        o1.textContent = id.slice(0, 14) + " (" + (r.status || "") + ")";
        var o2 = o1.cloneNode(true);
        baseSel.appendChild(o1);
        candSel.appendChild(o2);
      });
      if (prevB) baseSel.value = prevB;
      if (prevC) candSel.value = prevC;
    }
    var cmpBtn = byId("btn-run-compare");
    if (cmpBtn) cmpBtn.disabled = state.runs.length < 2;

    var cmpOut = byId("cmp-out");
    if (cmpOut) renderCompareOutput(cmpOut);
  }

  function renderAll() {
    renderCatalog();
    renderHistory();
    renderStepper(activeRun());
    renderFeed();
    renderComposer();
    renderRightPane();
  }
`;

export const WORKSPACE_UI_VIEW_SCRIPT = `${WORKSPACE_UI_FEED_SCRIPT}\n${WORKSPACE_UI_EVENTS_SCRIPT}`;

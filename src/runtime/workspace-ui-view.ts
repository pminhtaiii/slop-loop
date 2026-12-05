/**
 * View rendering & DOM event bindings script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_VIEW_SCRIPT = String.raw`
  function renderCatalog() {
    var box = byId("catalog-list");
    var sel = byId("composer-case");
    if (box) {
      clear(box);
      if (!state.catalog.length) {
        box.appendChild(el("div", "crumb", "No sample cases loaded."));
      } else {
        state.catalog.forEach(function (c) {
          var cid = c.caseId || c.id || "Case";
          var btn = el("button", "nav-item");
          btn.type = "button";
          btn.appendChild(el("span", null, cid + (c.title ? " — " + c.title : "")));
          btn.appendChild(el("span", "pill", "Run"));
          btn.addEventListener("click", function () {
            launchRun({ kind: "catalog", caseIds: [cid] }, "Sample Case: " + cid);
          });
          box.appendChild(btn);
        });
      }
    }
    if (sel) {
      clear(sel);
      state.catalog.forEach(function (c) {
        var cid = c.caseId || c.id;
        var opt = document.createElement("option");
        opt.value = cid;
        opt.textContent = cid + " — " + (c.title || "Controlled Python repair case");
        sel.appendChild(opt);
      });
    }
  }

  function renderHistory() {
    var box = byId("history-list");
    if (!box) return;
    clear(box);
    if (!state.runs.length) {
      box.appendChild(el("div", "crumb", "No runs yet in this session."));
      return;
    }
    state.runs.forEach(function (r) {
      var id = runIdOf(r);
      var btn = el("button", "nav-item" + (id === state.activeId ? " active" : ""));
      btn.type = "button";
      btn.appendChild(el("span", "mono", id.slice(0, 14)));
      btn.appendChild(el("span", "pill", r.status || "running"));
      btn.addEventListener("click", function () {
        state.activeId = id;
        state.workflow = "fix";
        refreshActive();
      });
      box.appendChild(btn);
    });
  }

  function renderStepper(run) {
    var bar = byId("pipeline-stepper");
    if (!bar) return;
    clear(bar);
    if (!run) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    var doneCount = 0;
    if (Array.isArray(run.milestones)) doneCount = Math.min(STAGES.length, run.milestones.length);
    if (run.status === "completed") doneCount = STAGES.length;
    STAGES.forEach(function (name, idx) {
      var cls = "step-chip";
      if (run && idx < doneCount) cls += " done";
      else if (run && idx === doneCount && run.status !== "failed") cls += " active";
      bar.appendChild(el("span", cls, (idx + 1) + ". " + name));
    });
  }

  function renderHero(feed) {
    var wf = WF_INFO[state.workflow] || WF_INFO.fix;
    var hero = el("div", "hero");
    var head = el("div");
    head.appendChild(el("h2", "hero-title", wf.title));
    head.appendChild(el("p", "hero-sub", wf.sub));
    hero.appendChild(head);

    if (state.workflow === "fix") {
      var grid = el("div", "card-grid");
      state.catalog.forEach(function (c) {
        var cid = c.caseId || c.id;
        var card = el("button", "starter-card");
        card.type = "button";
        var top = el("div", "starter-title");
        top.appendChild(el("span", null, cid + (c.title ? " • " + c.title : " • Repair Case")));
        top.appendChild(el("span", "pill ok", "Run"));
        card.appendChild(top);
        card.appendChild(el("div", "starter-desc", "Reproduces baseline, proposes fix plan for UC-05 approval, and verifies tests."));
        card.addEventListener("click", function () {
          launchRun({ kind: "catalog", caseIds: [cid] }, "Sample Case: " + cid);
        });
        grid.appendChild(card);
      });

      var customCard = el("button", "starter-card");
      customCard.type = "button";
      var cTop = el("div", "starter-title");
      cTop.appendChild(el("span", null, "Describe a Custom Python Bug"));
      cTop.appendChild(el("span", "pill", "Input"));
      customCard.appendChild(cTop);
      customCard.appendChild(el("div", "starter-desc", "Enter a bug title, failing pytest command, and description below."));
      customCard.addEventListener("click", function () {
        var modeBug = byId("mode-bug");
        if (modeBug) modeBug.click();
        var titleInput = byId("bug-title");
        if (titleInput) titleInput.focus();
      });
      grid.appendChild(customCard);
      hero.appendChild(grid);
    }

    if (state.previewMsg) {
      var pCard = el("div", "msg agent");
      pCard.appendChild(el("div", "msg-head", state.previewMsg.head));
      pCard.appendChild(el("div", "msg-title", state.previewMsg.title));
      pCard.appendChild(el("pre", "codebox", state.previewMsg.body));
      hero.appendChild(pCard);
    }
    feed.appendChild(hero);
  }

  function renderFeed() {
    var feed = byId("chat-feed");
    var crumb = byId("active-crumb");
    if (!feed) return;
    clear(feed);
    var run = activeRun();
    var id = runIdOf(run);
    if (crumb) crumb.textContent = run ? ("Run " + id.slice(0, 14) + " • " + (run.status || "active")) : "Coding Agent Studio";

    if (state.error) {
      var errCard = el("div", "msg agent");
      errCard.appendChild(el("div", "msg-title", "Notice"));
      errCard.appendChild(el("div", null, state.error));
      feed.appendChild(errCard);
    }

    if (!run) {
      renderHero(feed);
      return;
    }

    var userMsg = el("div", "msg user");
    userMsg.appendChild(el("div", "msg-head", "Operator Request"));
    var reqText = run._sourceLabel || (run.bindings && run.bindings[0] ? "Sample Case: " + run.bindings[0].caseId : id);
    userMsg.appendChild(el("div", null, reqText));
    feed.appendChild(userMsg);

    var milestones = Array.isArray(run.milestones) ? run.milestones : [];
    if (!milestones.length) {
      var waitCard = el("div", "msg agent");
      waitCard.appendChild(el("div", "msg-title", "Agent Status: " + (run.status || "running")));
      waitCard.appendChild(el("div", "crumb", "Waiting for runtime milestones..."));
      feed.appendChild(waitCard);
    } else {
      milestones.forEach(function (m, i) {
        var card = el("div", "msg agent");
        var head = el("div", "msg-head");
        head.appendChild(el("span", null, "Step " + (i + 1) + " • " + (m.stage || m.outcome || "milestone")));
        head.appendChild(el("span", "mono", m.timestamp || m.at || ""));
        card.appendChild(head);
        card.appendChild(el("div", "msg-title", m.label || m.message || m.summary || m.outcome || "Completed step"));
        if (m.detail || m.evidence) {
          card.appendChild(el("pre", "codebox", typeof m.detail === "string" ? m.detail : JSON.stringify(m.detail || m.evidence, null, 2)));
        }
        feed.appendChild(card);
      });
    }

    if (run.status === "waiting-approval") {
      var app = run._approval || {};
      var appCard = el("div", "msg agent approval");
      appCard.appendChild(el("div", "msg-head", "UC-05 Bound Human Approval Required"));
      appCard.appendChild(el("div", "msg-title", "Action: " + (app.actionKind || "apply_patch") + " (" + (app.node || "gate") + ")"));
      appCard.appendChild(el("div", "crumb mono", "digest: " + (app.presentationDigest || "pending")));
      var row = el("div", "top-actions");
      row.style.marginTop = "10px";
      if (app.status === "approved") {
        var contBtn = el("button", "btn primary", "Resume & Continue");
        contBtn.type = "button";
        contBtn.addEventListener("click", function () {
          resumeAndContinue(run, app.decisionId, "resume").catch(function (err) {
            state.error = err.message;
            renderAll();
          });
        });
        row.appendChild(contBtn);
      } else {
        var yesBtn = el("button", "btn primary", "Approve Action");
        yesBtn.type = "button";
        yesBtn.addEventListener("click", function () { submitDecision(run, "approved"); });
        var noBtn = el("button", "btn danger", "Reject");
        noBtn.type = "button";
        noBtn.addEventListener("click", function () { submitDecision(run, "rejected"); });
        row.appendChild(yesBtn);
        row.appendChild(noBtn);
      }
      appCard.appendChild(row);
      feed.appendChild(appCard);
    }

    if (run.status === "waiting-info") {
      var qCard = el("div", "msg agent approval");
      qCard.appendChild(el("div", "msg-head", "Clarification Requested"));
      var promptText = (run.workflowClarification && run.workflowClarification.questions && run.workflowClarification.questions[0] && run.workflowClarification.questions[0].text) || "Provide operator clarification";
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
      var repCard = el("div", "msg agent");
      repCard.appendChild(el("div", "msg-head", "Final Evaluation Report"));
      repCard.appendChild(el("div", "msg-title", "Outcome: " + (run.workflowReport.outcome || run.status)));
      repCard.appendChild(el("pre", "codebox", JSON.stringify(run.workflowReport, null, 2)));
      feed.appendChild(repCard);
    }
  }

  function renderComposer() {
    var wf = WF_INFO[state.workflow] || WF_INFO.fix;
    var fixBox = byId("fix-controls");
    var otherBox = byId("other-wf-controls");
    var hint = byId("composer-hint");
    var btn = byId("btn-send");
    if (fixBox) fixBox.classList.toggle("hidden", state.workflow !== "fix");
    if (otherBox) otherBox.classList.toggle("hidden", state.workflow === "fix");
    if (hint) hint.textContent = wf.hint;
    if (btn) btn.textContent = wf.btn;

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var i = 0; i < wfBtns.length; i++) {
      wfBtns[i].classList.toggle("active", wfBtns[i].getAttribute("data-wf") === state.workflow);
    }
  }

  function renderRightPane() {
    var metricsBox = byId("tab-metrics");
    var compareBox = byId("tab-compare");
    var drawer = byId("token-drawer");
    var tMetrics = byId("tab-btn-metrics");
    var tCompare = byId("tab-btn-compare");
    if (metricsBox) metricsBox.classList.toggle("hidden", state.rightTab !== "metrics");
    if (compareBox) compareBox.classList.toggle("hidden", state.rightTab !== "compare");
    if (tMetrics) tMetrics.classList.toggle("primary", state.rightTab === "metrics");
    if (tCompare) tCompare.classList.toggle("primary", state.rightTab === "compare");
    if (drawer) drawer.classList.toggle("hidden", !state.tokenOpen);

    var total = state.runs.length;
    var passed = state.runs.filter(function (r) { return r.status === "completed"; }).length;
    var blocked = state.runs.filter(function (r) {
      return r.status === "waiting-approval" || r.status === "waiting-info" || r.status === "failed";
    }).length;
    var rate = total ? Math.round((passed / total) * 100) + "%" : "—";
    var totalTokens = state.runs.reduce(function (acc, r) {
      return acc + (r.usage && typeof r.usage.tokensConsumed === "number" ? r.usage.tokensConsumed : 0);
    }, 0);

    var mTotal = byId("m-runs");
    var mTokens = byId("m-tokens");
    var mLatency = byId("m-latency");
    var mStage = byId("m-stage");
    var mApprovals = byId("m-approvals");
    if (mTotal) mTotal.textContent = total + " (" + rate + ")";
    if (mTokens) mTokens.textContent = totalTokens ? String(totalTokens) : (total ? "Controlled" : "—");
    if (mLatency) mLatency.textContent = total ? "< 2.0s" : "—";
    if (mStage) mStage.textContent = blocked ? "Approval/Gate" : "None";
    if (mApprovals) mApprovals.textContent = String(blocked);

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

    var cmpOut = byId("cmp-out");
    if (cmpOut) {
      cmpOut.textContent = state.compareResult ? JSON.stringify(state.compareResult, null, 2) : "Select two runs to compare.";
    }
  }

  function renderAll() {
    renderCatalog();
    renderHistory();
    renderStepper(activeRun());
    renderFeed();
    renderComposer();
    renderRightPane();
  }

  function bindEvents() {
    var themeBtns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < themeBtns.length; i++) {
      themeBtns[i].addEventListener("click", function (e) {
        applyTheme(e.currentTarget.getAttribute("data-theme-btn"));
      });
    }

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var j = 0; j < wfBtns.length; j++) {
      wfBtns[j].addEventListener("click", function (e) {
        state.workflow = e.currentTarget.getAttribute("data-wf");
        state.activeId = null;
        state.previewMsg = null;
        renderAll();
      });
    }

    var newBtn = byId("btn-new-task");
    if (newBtn) {
      newBtn.addEventListener("click", function () {
        state.activeId = null;
        state.previewMsg = null;
        renderAll();
      });
    }

    var tokToggle = byId("btn-toggle-token");
    if (tokToggle) {
      tokToggle.addEventListener("click", function () {
        state.tokenOpen = !state.tokenOpen;
        renderRightPane();
      });
    }

    var modeCat = byId("mode-catalog");
    var modeBug = byId("mode-bug");
    var catRow = byId("composer-catalog-row");
    var bugRow = byId("composer-bug-row");
    function setMode(m) {
      state.mode = m;
      if (modeCat) modeCat.classList.toggle("primary", m === "catalog");
      if (modeBug) modeBug.classList.toggle("primary", m === "bug");
      if (catRow) catRow.classList.toggle("hidden", m !== "catalog");
      if (bugRow) bugRow.classList.toggle("hidden", m !== "bug");
    }
    if (modeCat) modeCat.addEventListener("click", function () { setMode("catalog"); });
    if (modeBug) modeBug.addEventListener("click", function () { setMode("bug"); });

    var sendBtn = byId("btn-send");
    if (sendBtn) {
      sendBtn.addEventListener("click", function () {
        if (state.workflow !== "fix") {
          var p = byId("wf-prompt");
          var txt = p && p.value.trim() ? p.value.trim() : "(no input provided)";
          state.previewMsg = {
            head: "Workflow Preview • " + state.workflow.toUpperCase(),
            title: "Input staged for " + (WF_INFO[state.workflow] ? WF_INFO[state.workflow].title : state.workflow),
            body: "Prompt:\n" + txt + "\n\nNote: Live HTTP endpoints in console-server.ts currently execute UC-03/04/05 (Fix Bug). Wire UC-01/02/06 routes here when integration completes."
          };
          renderFeed();
          return;
        }
        if (state.mode === "catalog") {
          var sel = byId("composer-case");
          if (sel && sel.value) {
            launchRun({ kind: "catalog", caseIds: [sel.value] }, "Sample Case: " + sel.value);
          }
        } else {
          var titleEl = byId("bug-title");
          var descEl = byId("bug-desc");
          var cmdEl = byId("bug-cmd");
          var summary = descEl ? descEl.value.trim() : "";
          var title = titleEl ? titleEl.value.trim() : "";
          if (!summary && !title) return;
          launchRun({
            kind: "bug",
            repositoryId: state.repositoryIds[0] || "repo-1",
            checkSetId: state.checkSetIds[0] || "checks-1",
            bugInput: {
              title: title || "Operator Bug Report",
              summary: summary || title,
              failingCommand: (cmdEl && cmdEl.value.trim()) || "pytest"
            }
          }, title || summary);
        }
      });
    }

    var tokInput = byId("token-input");
    var tokBtn = byId("btn-save-token");
    if (tokInput) tokInput.value = state.token;
    if (tokBtn && tokInput) {
      tokBtn.addEventListener("click", function () {
        state.token = tokInput.value.trim();
        sessionStorage.setItem(TOKEN_KEY, state.token);
        loadCatalog();
      });
    }

    var tMetrics = byId("tab-btn-metrics");
    var tCompare = byId("tab-btn-compare");
    if (tMetrics) tMetrics.addEventListener("click", function () { state.rightTab = "metrics"; renderRightPane(); });
    if (tCompare) tCompare.addEventListener("click", function () { state.rightTab = "compare"; renderRightPane(); });

    var cmpBtn = byId("btn-run-compare");
    if (cmpBtn) cmpBtn.addEventListener("click", runCompare);
  }

  applyTheme(state.theme);
  bindEvents();
  renderAll();
  loadCatalog();
`;

/**
 * View rendering & DOM event bindings script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_VIEW_SCRIPT = String.raw`
  function renderHistory() {
    var box = byId("history-list");
    if (!box) return;
    clear(box);
    if (!state.runs.length) {
      box.appendChild(el("div", "crumb", "No runs yet."));
      return;
    }
    var sorted = state.runs.slice().sort(function (a, b) {
      return Number(isRunPinned(runIdOf(b))) - Number(isRunPinned(runIdOf(a)));
    });
    sorted.forEach(function (r) {
      var id = runIdOf(r);
      var pinned = isRunPinned(id);
      var row = el("div", "hist-row");
      var btn = el("button", "nav-item" + (id === state.activeId ? " active" : ""));
      btn.type = "button";
      btn.appendChild(el("span", "mono", (pinned ? "* " : "") + runLabel(r)));
      btn.appendChild(el("span", "pill", r.status || "running"));
      btn.addEventListener("click", function () {
        state.activeId = id;
        state.workflow = "fix";
        state.inspectorOpen = true;
        refreshActive();
      });
      var acts = el("div", "hist-actions");
      var pinBtn = el("button", "hist-act" + (pinned ? " pinned" : ""), pinned ? "Unpin" : "Pin");
      pinBtn.type = "button";
      pinBtn.addEventListener("click", function (e) { e.stopPropagation(); togglePinRun(id); });
      var renBtn = el("button", "hist-act", "Ren");
      renBtn.type = "button";
      renBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        var val = window.prompt("Rename run:", runLabel(r));
        if (val !== null) renameRun(id, val);
      });
      var delBtn = el("button", "hist-act", "Del");
      delBtn.type = "button";
      delBtn.addEventListener("click", function (e) { e.stopPropagation(); deleteRun(id); });
      acts.appendChild(pinBtn);
      acts.appendChild(renBtn);
      acts.appendChild(delBtn);
      row.appendChild(btn);
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  function renderHero(feed) {
    var wf = WF_INFO[state.workflow] || WF_INFO.fix;
    var hero = el("div", "hero");
    var repoName = activeRepoName();
    hero.appendChild(el("div", "repo-pill mono", "repo: " + repoName + " • branch: " + state.selectedBranch));
    hero.appendChild(el("h1", "hero-title", wf.title));
    hero.appendChild(el("p", "hero-sub", wf.sub));

    renderUc06Section(hero);
    renderUc04Section(hero);

    if (state.previewMsg) {
      var pCard = el("div", "msg");
      pCard.style.textAlign = "left";
      pCard.appendChild(el("div", "msg-head", state.previewMsg.head));
      pCard.appendChild(el("div", "msg-title", state.previewMsg.title));
      pCard.appendChild(el("pre", "codebox", state.previewMsg.body));
      hero.appendChild(pCard);
    }
    feed.appendChild(hero);
  }

  function renderFeed() {
    var feed = byId("chat-feed");
    var center = byId("center-pane");
    var crumb = byId("active-crumb");
    if (!feed) return;
    clear(feed);
    var run = activeRun();
    var id = runIdOf(run);
    var isEmpty = !run;
    if (center) center.classList.toggle("is-empty", isEmpty);
    if (crumb) crumb.textContent = run ? (id.slice(0, 14) + " • " + (run.status || "active")) : "Coding Agent";

    if (state.error) {
      var errCard = el("div", "msg");
      errCard.appendChild(el("div", "msg-title", "Notice"));
      errCard.appendChild(el("div", null, state.error));
      feed.appendChild(errCard);
    }

    if (!run) {
      renderHero(feed);
      return;
    }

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
      milestones.forEach(function (m, i) {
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
            card.appendChild(el("pre", "codebox", txtDetail));
          }
        }
        feed.appendChild(card);
      });
    }

    if (run.status === "waiting-approval") {
      var app = run._approval || {};
      var appCard = el("div", "msg approval");
      appCard.appendChild(el("div", "msg-head", "Approval Required"));
      appCard.appendChild(el("div", "msg-title", "Action: " + (app.actionKind || "apply_patch") + " (" + (app.node || "gate") + ")"));
      appCard.appendChild(el("div", "crumb mono", "digest: " + (app.presentationDigest || "pending")));
      var diffText = app.diff || app.patch || (typeof app.summary === "string" ? app.summary : (app.plan ? JSON.stringify(app.plan, null, 2) : ""));
      if (diffText) renderDiffBox(appCard, diffText);
      var row = el("div", "top-actions");
      row.style.marginTop = "10px";
      if (app.status === "approved") {
        var contBtn = el("button", "btn primary", "Resume & Continue");
        contBtn.type = "button";
        contBtn.addEventListener("click", function () {
          resumeAndContinue(run, undefined, "resume").catch(function (err) {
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
      repHead.appendChild(el("span", null, "Final Report"));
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
      repCard.appendChild(el("div", "msg-title", "Outcome: " + (run.workflowReport.outcome || run.status)));
      repCard.appendChild(el("pre", "codebox", JSON.stringify(run.workflowReport, null, 2)));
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
    if (promptEl) promptEl.placeholder = wf.placeholder;
    if (cmdRow) cmdRow.classList.toggle("hidden", state.workflow !== "fix");
    if (rangeRow) rangeRow.classList.toggle("hidden", state.workflow !== "review");
    if (btn) btn.textContent = wf.btn;

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var i = 0; i < wfBtns.length; i++) {
      wfBtns[i].classList.toggle("active", wfBtns[i].getAttribute("data-wf") === state.workflow);
    }
  }

  function renderRightPane() {
    var shell = byId("app-shell");
    var pane = byId("right-pane");
    var toggleBtn = byId("btn-toggle-telemetry");
    var modal = byId("token-modal");
    var themeModal = byId("theme-modal");
    var showInspector = state.inspectorOpen && state.runs.length > 0;
    if (shell) shell.classList.toggle("with-inspector", showInspector);
    if (pane) pane.classList.toggle("hidden", !showInspector);
    if (toggleBtn) toggleBtn.classList.toggle("hidden", state.runs.length === 0);
    if (modal) modal.classList.toggle("hidden", !state.tokenOpen);
    if (themeModal) themeModal.classList.toggle("hidden", !state.themeOpen);

    var metricsBox = byId("tab-metrics");
    var compareBox = byId("tab-compare");
    var tMetrics = byId("tab-btn-metrics");
    var tCompare = byId("tab-btn-compare");
    if (metricsBox) metricsBox.classList.toggle("hidden", state.rightTab !== "metrics");
    if (compareBox) compareBox.classList.toggle("hidden", state.rightTab !== "compare");
    if (tMetrics) tMetrics.classList.toggle("primary", state.rightTab === "metrics");
    if (tCompare) tCompare.classList.toggle("primary", state.rightTab === "compare");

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
    var mModel = byId("m-model");
    var mTokens = byId("m-tokens");
    var mCost = byId("m-cost");
    var mLatency = byId("m-latency");
    var mApprovals = byId("m-approvals");
    var active = activeRun();
    if (mTotal) mTotal.textContent = total + " (" + rate + ")";
    if (mModel) mModel.textContent = (active && active.model) || state.modelName || "Controlled";
    if (mTokens) mTokens.textContent = String(totalTokens);
    if (mCost) mCost.textContent = "$" + totalCost.toFixed(5);
    if (mLatency) mLatency.textContent = total ? "< 2.0s" : "—";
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

  function bindEvents() {
    var openTheme = byId("btn-open-theme");
    var closeTheme = byId("btn-close-theme");
    if (openTheme) openTheme.addEventListener("click", function () { state.themeOpen = true; renderRightPane(); });
    if (closeTheme) closeTheme.addEventListener("click", function () { state.themeOpen = false; renderRightPane(); });

    var themeBtns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < themeBtns.length; i++) {
      themeBtns[i].addEventListener("click", function (e) {
        applyTheme(e.currentTarget.getAttribute("data-theme-btn"));
      });
    }

    var bgFile = byId("bg-file");
    if (bgFile) {
      bgFile.addEventListener("change", function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
          state.bgUrl = typeof reader.result === "string" ? reader.result : "";
          try { localStorage.setItem(BG_KEY, state.bgUrl); } catch (_) {}
          applyWallpaper();
        };
        reader.readAsDataURL(file);
      });
    }
    var dimRange = byId("bg-dim-range");
    var blurRange = byId("bg-blur-range");
    if (dimRange) {
      dimRange.value = String(state.bgDim);
      dimRange.addEventListener("input", function () {
        state.bgDim = Number(dimRange.value);
        localStorage.setItem(DIM_KEY, String(state.bgDim));
        applyWallpaper();
      });
    }
    if (blurRange) {
      blurRange.value = String(state.bgBlur);
      blurRange.addEventListener("input", function () {
        state.bgBlur = Number(blurRange.value);
        localStorage.setItem(BLUR_KEY, String(state.bgBlur));
        applyWallpaper();
      });
    }
    var clearBg = byId("btn-clear-bg");
    if (clearBg) {
      clearBg.addEventListener("click", function () {
        state.bgUrl = "";
        localStorage.removeItem(BG_KEY);
        if (bgFile) bgFile.value = "";
        applyWallpaper();
      });
    }

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var j = 0; j < wfBtns.length; j++) {
      wfBtns[j].addEventListener("click", function (e) {
        state.workflow = e.currentTarget.getAttribute("data-wf");
        state.activeId = null;
        state.previewMsg = null;
        state.error = null;
        if (state.workflow === "recovery") {
          loadUc04Status();
          return;
        }
        renderAll();
      });
    }

    var newBtn = byId("btn-new-task");
    if (newBtn) {
      newBtn.addEventListener("click", function () {
        state.activeId = null;
        state.previewMsg = null;
        state.inspectorOpen = false;
        renderAll();
      });
    }

    var closeTok = byId("btn-close-token");
    if (closeTok) closeTok.addEventListener("click", function () { state.tokenOpen = false; renderRightPane(); });

    var telToggle = byId("btn-toggle-telemetry");
    if (telToggle) telToggle.addEventListener("click", function () { state.inspectorOpen = !state.inspectorOpen; renderRightPane(); });

    var sendBtn = byId("btn-send");
    var repoBtn = byId("btn-repo-picker");
    var repoSearch = byId("repo-search");
    var addRepoBtn = byId("btn-add-repo");
    if (repoBtn) {
      repoBtn.addEventListener("click", function () {
        state.repoMenuOpen = !state.repoMenuOpen;
        renderRepoPicker();
        if (state.repoMenuOpen && repoSearch) repoSearch.focus();
      });
    }
    if (repoSearch) {
      repoSearch.addEventListener("input", function () {
        state.repoSearch = repoSearch.value;
        renderRepoPicker();
      });
    }
    if (addRepoBtn) {
      addRepoBtn.addEventListener("click", function () {
        var repoInput = byId("bug-repo");
        var typed = repoInput && repoInput.value.trim();
        var next = typed || ("repo-" + (state.customRepos.length + 1));
        if (state.customRepos.indexOf(next) === -1) state.customRepos.push(next);
        state.selectedRepo = next;
        state.repoMenuOpen = false;
        renderAll();
      });
    }
    if (sendBtn) {
      sendBtn.addEventListener("click", function () {
        var promptEl = byId("main-prompt");
        var txt = promptEl ? promptEl.value.trim() : "";
        if (state.workflow === "review") {
          var rangeEl = byId("review-range");
          runUc06Review(txt, rangeEl ? rangeEl.value : "");
          return;
        }
        if (state.workflow === "recovery") {
          loadUc04Status();
          return;
        }
        if (state.workflow !== "fix") {
          state.previewMsg = {
            head: "Workflow Preview • " + (WF_INFO[state.workflow] ? WF_INFO[state.workflow].title : state.workflow),
            title: "Staged Prompt",
            body: (txt || "(no input provided)") + "\n\nReady to connect to the backend handler."
          };
          renderFeed();
          return;
        }
        if (!txt) return;
        var cmdEl = byId("bug-cmd");
        var repoEl = byId("bug-repo");
        var repoVal = repoEl ? repoEl.value.trim() : "";
        var targetRepo = state.repositoryIds.indexOf(activeRepoName()) !== -1 ? activeRepoName() : (state.repositoryIds[0] || "repo-1");
        launchRun({
          kind: "bug",
          repositoryId: targetRepo,
          checkSetId: state.checkSetIds[0] || "checks-1",
          bugInput: {
            title: txt.split("\n")[0].slice(0, 80),
            summary: repoVal ? (txt + "\n\nTarget: " + repoVal) : (state.selectedRepo && state.selectedRepo !== state.repositoryIds[0] ? (txt + "\n\nTarget: " + state.selectedRepo) : txt),
            failingCommand: (cmdEl && cmdEl.value.trim()) || "pytest"
          }
        }, repoVal ? (txt + " (" + repoVal + ")") : txt);
      });
    }

    var tokInput = byId("token-input");
    var tokBtn = byId("btn-save-token");
    if (tokInput) tokInput.value = state.token;
    if (tokBtn && tokInput) {
      tokBtn.addEventListener("click", function () {
        state.token = tokInput.value.trim();
        sessionStorage.setItem(TOKEN_KEY, state.token);
        state.tokenOpen = false;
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
  applyWallpaper();
  bindEvents();
  renderAll();
  loadCatalog();
`;

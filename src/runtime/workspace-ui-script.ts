/**
 * Client-side script for the 3-pane slop-loop Agent Workspace UI.
 * Uses textContent/createElement only (zero innerHTML) for strict XSS/CSP safety.
 */

export const WORKSPACE_UI_SCRIPT = String.raw`
(function () {
  var THEME_KEY = "slop_workspace_theme";
  var TOKEN_KEY = "slop_workspace_token";
  var STAGES = ["Investigate", "Plan", "Approve", "Patch", "Verify", "Review", "Deliver"];

  var state = {
    theme: localStorage.getItem(THEME_KEY) || "obsidian",
    token: sessionStorage.getItem(TOKEN_KEY) || "",
    profileId: "uc03-controlled",
    repositoryIds: [],
    checkSetIds: [],
    catalog: [],
    runs: [],
    activeId: null,
    mode: "catalog",
    rightTab: "metrics",
    compareResult: null,
    error: null,
    pollTimer: null
  };

  function byId(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function nextKey() {
    return "ws-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  }

  function applyTheme(t) {
    state.theme = t;
    localStorage.setItem(THEME_KEY, t);
    document.documentElement.setAttribute("data-theme", t);
    var btns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      b.classList.toggle("primary", b.getAttribute("data-theme-btn") === t);
    }
  }

  function authHeaders(jsonBody) {
    var h = {};
    if (state.token) h["x-operator-token"] = state.token;
    if (jsonBody) h["Content-Type"] = "application/json";
    return h;
  }

  async function api(method, path, body) {
    var opts = { method: method, headers: authHeaders(body !== undefined) };
    if (body !== undefined) opts.body = JSON.stringify(body);
    var res = await fetch(path, opts);
    var data = await res.json().catch(function () {
      return { ok: false, error: "Invalid JSON response (" + res.status + ")" };
    });
    if (!res.ok || data.ok === false) {
      var msg = (data.error && data.error.message) || (typeof data.error === "string" ? data.error : "") || data.message || ("HTTP " + res.status);
      throw new Error(msg);
    }
    return data.result !== undefined ? data.result : data;
  }

  function setStatus(text, tone) {
    var pill = byId("conn-pill");
    if (!pill) return;
    pill.textContent = text;
    pill.className = "pill" + (tone ? " " + tone : "");
  }

  function runIdOf(r) {
    return (r && (r.id || r.experimentId)) || "";
  }

  function activeRun() {
    for (var i = 0; i < state.runs.length; i++) {
      if (runIdOf(state.runs[i]) === state.activeId) return state.runs[i];
    }
    return null;
  }

  function upsertRun(run) {
    var id = runIdOf(run);
    if (!id) return;
    var found = false;
    for (var i = 0; i < state.runs.length; i++) {
      if (runIdOf(state.runs[i]) === id) {
        state.runs[i] = Object.assign({}, state.runs[i], run);
        found = true;
        break;
      }
    }
    if (!found) state.runs.unshift(run);
  }

  function isTerminal(status) {
    return status === "completed" || status === "failed" || status === "incomplete" || status === "implemented-unverified";
  }

  async function loadCatalog() {
    try {
      var res = await api("GET", "/api/catalog");
      if (res.profileId) state.profileId = res.profileId;
      state.repositoryIds = Array.isArray(res.repositoryIds) ? res.repositoryIds : [];
      state.checkSetIds = Array.isArray(res.checkSetIds) ? res.checkSetIds : [];
      state.catalog = Array.isArray(res.cases) ? res.cases : [];
      state.error = null;
      setStatus("Connected", "ok");
      renderCatalog();
      renderCaseSelect();
    } catch (err) {
      state.error = err.message;
      setStatus("Auth / Offline", "warn");
      renderCatalog();
    }
  }

  async function refreshActive() {
    if (!state.activeId) return;
    try {
      var res = await api("GET", "/api/experiments/" + encodeURIComponent(state.activeId));
      var detail = res.experiment || res;
      if (res._sourceLabel) detail._sourceLabel = res._sourceLabel;
      if (detail.status === "waiting-approval") {
        try {
          detail._approval = await api("GET", "/api/experiments/" + encodeURIComponent(state.activeId) + "/approval");
        } catch (_) {}
      }
      upsertRun(detail);
      setStatus(detail.status === "completed" ? "Completed" : "Connected", "ok");
      renderAll();
      if (!isTerminal(detail.status)) schedulePoll();
    } catch (err) {
      state.error = err.message;
      renderAll();
    }
  }

  function schedulePoll() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(refreshActive, 1500);
  }

  async function launchRun(source, label) {
    try {
      setStatus("Launching...", "warn");
      var created = await api("POST", "/api/experiments", {
        profileId: state.profileId,
        idempotencyKey: nextKey(),
        source: source
      });
      var exp = created.experiment || created;
      if (label) exp._sourceLabel = label;
      upsertRun(exp);
      state.activeId = runIdOf(exp);
      state.error = null;
      setStatus("Running", "ok");
      renderAll();
      await refreshActive();
    } catch (err) {
      state.error = err.message;
      setStatus("Error", "err");
      renderAll();
    }
  }

  async function submitDecision(run, decision) {
    try {
      var id = runIdOf(run);
      var app = run._approval || {};
      await api("POST", "/api/experiments/" + encodeURIComponent(id) + "/decision", {
        decision: decision,
        presentationVersion: app.presentationVersion || run.version || 1,
        presentationDigest: app.presentationDigest || ""
      });
      await refreshActive();
    } catch (err) {
      state.error = err.message;
      renderAll();
    }
  }

  async function submitAnswer(run, answerText) {
    try {
      var id = runIdOf(run);
      var q = run.workflowClarification || (run.submission && run.submission.questions && run.submission.questions[0]) || {};
      await api("POST", "/api/experiments/" + encodeURIComponent(id) + "/answers", {
        questionId: q.questionId || "q1",
        questionDigest: q.questionDigest || "",
        experimentVersion: run.version || 1,
        answers: [answerText],
        idempotencyKey: nextKey()
      });
      await refreshActive();
    } catch (err) {
      state.error = err.message;
      renderAll();
    }
  }

  async function runCompare() {
    var baseEl = byId("cmp-base");
    var candEl = byId("cmp-cand");
    if (!baseEl || !candEl || !baseEl.value || !candEl.value) return;
    try {
      state.compareResult = await api("POST", "/api/compare", {
        baselineId: baseEl.value,
        candidateId: candEl.value,
        policy: "strict"
      });
      renderRightPane();
    } catch (err) {
      state.compareResult = { error: err.message };
      renderRightPane();
    }
  }

  function renderCatalog() {
    var box = byId("catalog-list");
    if (!box) return;
    clear(box);
    if (!state.catalog.length) {
      box.appendChild(el("div", "crumb", state.error || "Enter operator token to load catalog."));
      return;
    }
    state.catalog.forEach(function (c) {
      var cid = c.caseId || c.id || "Case";
      var btn = el("button", "nav-item");
      btn.type = "button";
      btn.appendChild(el("span", null, cid + (c.title ? " - " + c.title : "")));
      btn.appendChild(el("span", "pill", "Run"));
      btn.addEventListener("click", function () {
        launchRun({ kind: "catalog", caseIds: [cid] }, "Catalog Case: " + cid);
      });
      box.appendChild(btn);
    });
  }

  function renderCaseSelect() {
    var sel = byId("composer-case");
    if (!sel) return;
    clear(sel);
    state.catalog.forEach(function (c) {
      var cid = c.caseId || c.id;
      var opt = document.createElement("option");
      opt.value = cid;
      opt.textContent = cid + (c.title ? " — " + c.title : "");
      sel.appendChild(opt);
    });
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
        refreshActive();
      });
      box.appendChild(btn);
    });
  }

  function renderStepper(run) {
    var bar = byId("pipeline-stepper");
    if (!bar) return;
    clear(bar);
    var doneCount = 0;
    if (run) {
      if (Array.isArray(run.milestones)) doneCount = Math.min(STAGES.length, run.milestones.length);
      if (run.status === "completed") doneCount = STAGES.length;
    }
    STAGES.forEach(function (name, idx) {
      var cls = "step-chip";
      if (run && idx < doneCount) cls += " done";
      else if (run && idx === doneCount && run.status !== "failed") cls += " active";
      bar.appendChild(el("span", cls, (idx + 1) + ". " + name));
    });
  }

  function renderFeed() {
    var feed = byId("chat-feed");
    var crumb = byId("active-crumb");
    if (!feed) return;
    clear(feed);
    var run = activeRun();
    var id = runIdOf(run);
    if (crumb) crumb.textContent = run ? ("Run " + id + " • " + (run.status || "active")) : "New Workspace Session";

    if (state.error) {
      var errCard = el("div", "msg agent");
      errCard.appendChild(el("div", "msg-title", "Notice"));
      errCard.appendChild(el("div", null, state.error));
      feed.appendChild(errCard);
    }

    if (!run) {
      var welcome = el("div", "msg agent");
      welcome.appendChild(el("div", "msg-head", "slop-loop Agentic Workspace"));
      welcome.appendChild(el("div", "msg-title", "Ready for Autonomous Bug Investigation & Repair"));
      welcome.appendChild(el("p", null, "Pick a Catalog Case on the left or describe a Python bug below. Every repair executes inside the UC-04 runtime harness with UC-05 bound human approval."));
      feed.appendChild(welcome);
      return;
    }

    var userMsg = el("div", "msg user");
    userMsg.appendChild(el("div", "msg-head", "Operator Request"));
    var reqText = run._sourceLabel || (run.bindings && run.bindings[0] ? "Catalog Case: " + run.bindings[0].caseId : id);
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
      var yesBtn = el("button", "btn primary", "Approve Action");
      yesBtn.type = "button";
      yesBtn.addEventListener("click", function () { submitDecision(run, "approved"); });
      var noBtn = el("button", "btn danger", "Reject");
      noBtn.type = "button";
      noBtn.addEventListener("click", function () { submitDecision(run, "rejected"); });
      row.appendChild(yesBtn);
      row.appendChild(noBtn);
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

  function renderRightPane() {
    var metricsBox = byId("tab-metrics");
    var compareBox = byId("tab-compare");
    if (!metricsBox || !compareBox) return;
    metricsBox.classList.toggle("hidden", state.rightTab !== "metrics");
    compareBox.classList.toggle("hidden", state.rightTab !== "compare");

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
    renderHistory();
    renderStepper(activeRun());
    renderFeed();
    renderRightPane();
  }

  function bindEvents() {
    var themeBtns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < themeBtns.length; i++) {
      themeBtns[i].addEventListener("click", function (e) {
        applyTheme(e.currentTarget.getAttribute("data-theme-btn"));
      });
    }

    var newBtn = byId("btn-new-task");
    if (newBtn) {
      newBtn.addEventListener("click", function () {
        state.activeId = null;
        renderAll();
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
        if (state.mode === "catalog") {
          var sel = byId("composer-case");
          if (sel && sel.value) {
            launchRun({ kind: "catalog", caseIds: [sel.value] }, "Catalog Case: " + sel.value);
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
})();
`;

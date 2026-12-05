/**
 * Core state, theme, and API client script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_SCRIPT = String.raw`
  var THEME_KEY = "slop_workspace_theme";
  var TOKEN_KEY = "slop_workspace_token";
  var RUNS_KEY = "slop_workspace_runs";
  var BG_KEY = "slop_workspace_bg";
  var DIM_KEY = "slop_workspace_dim";
  var BLUR_KEY = "slop_workspace_blur";
  var THEMES = ["obsidian", "slate", "paper"];
  var STAGES = ["Investigate", "Plan", "Approve", "Patch", "Verify", "Review", "Deliver"];
  var WF_INFO = {
    fix: {
      title: "What Python bug should we fix?",
      sub: "Investigates the repository, proposes a repair plan for your approval, patches files, and verifies tests.",
      placeholder: "Describe the Python bug, expected behavior, and constraints...",
      btn: "Run Agent"
    },
    triage: {
      title: "Triage a GitHub Issue",
      sub: "Evaluates issue clarity, identifies missing reproduction details, and recommends triage labels.",
      placeholder: "Paste the issue title and body to triage...",
      btn: "Preview Triage"
    },
    rag: {
      title: "Ask Questions About the Codebase",
      sub: "Searches the Python repository semantically and by exact symbol with verified file and line citations.",
      placeholder: "Ask how a module, class, or function works...",
      btn: "Preview Query"
    },
    review: {
      title: "Review Code & Pull Requests",
      sub: "Audits changes against repository coding standards and feature specifications.",
      placeholder: "Describe a PR, branch, or diff to review...",
      btn: "Preview Review"
    }
  };

  var state = {
    theme: localStorage.getItem(THEME_KEY) || "obsidian",
    token: sessionStorage.getItem(TOKEN_KEY) || "",
    bgUrl: localStorage.getItem(BG_KEY) || "",
    bgDim: Number(localStorage.getItem(DIM_KEY) || "72"),
    bgBlur: Number(localStorage.getItem(BLUR_KEY) || "12"),
    workflow: "fix",
    viewMode: "chat",
    ideTab: "code",
    ideFile: "workspace/overview",
    profileId: "uc03-controlled",
    repositoryIds: [],
    checkSetIds: [],
    catalog: [],
    runs: [],
    activeId: null,
    rightTab: "metrics",
    inspectorOpen: false,
    tokenOpen: false,
    themeOpen: false,
    compareResult: null,
    previewMsg: null,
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
    var chosen = THEMES.indexOf(t) !== -1 ? t : "obsidian";
    state.theme = chosen;
    localStorage.setItem(THEME_KEY, chosen);
    document.documentElement.setAttribute("data-theme", chosen);
    var btns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("primary", btns[i].getAttribute("data-theme-btn") === chosen);
    }
  }

  function applyWallpaper() {
    var layer = byId("bg-layer");
    var dimEl = byId("bg-dim");
    var dimVal = byId("bg-dim-val");
    var blurVal = byId("bg-blur-val");
    if (layer) layer.style.backgroundImage = state.bgUrl ? "url(" + state.bgUrl + ")" : "none";
    document.body.classList.toggle("has-bg", Boolean(state.bgUrl));
    if (dimEl) dimEl.style.opacity = String(state.bgDim / 100);
    document.documentElement.style.setProperty("--glass-blur", state.bgBlur + "px");
    if (dimVal) dimVal.textContent = state.bgDim + "%";
    if (blurVal) blurVal.textContent = state.bgBlur + "px";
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

  function saveRunIds() {
    try {
      var ids = state.runs.map(runIdOf).filter(Boolean).slice(0, 20);
      sessionStorage.setItem(RUNS_KEY, JSON.stringify({ activeId: state.activeId, ids: ids }));
    } catch (_) {}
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
    saveRunIds();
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
      setStatus(state.token ? "Connected" : "Token Needed", state.token ? "ok" : "warn");
      try {
        var saved = JSON.parse(sessionStorage.getItem(RUNS_KEY) || "null");
        if (saved && Array.isArray(saved.ids) && !state.runs.length) {
          state.runs = saved.ids.map(function (id) { return { id: id, status: "loading" }; });
          state.activeId = saved.activeId || saved.ids[0] || null;
        }
      } catch (_) {}
      renderAll();
      if (state.activeId) await refreshActive();
    } catch (err) {
      state.error = err.message;
      setStatus("Offline", "err");
      renderAll();
    }
  }

  async function refreshActive() {
    if (!state.activeId) return;
    try {
      var res = await api("GET", "/api/experiments/" + encodeURIComponent(state.activeId));
      var detail = res.experiment || res;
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
      state.workflow = "fix";
      state.previewMsg = null;
      state.inspectorOpen = true;
      setStatus("Running...", "warn");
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
      renderAll();
      await refreshActive();
    } catch (err) {
      state.error = err.message;
      if (String(err.message).indexOf("TOKEN") !== -1) state.tokenOpen = true;
      setStatus("Error", "err");
      renderAll();
    }
  }

  async function resumeAndContinue(run, decisionRef, kind) {
    var id = runIdOf(run);
    var fresh = await api("GET", "/api/experiments/" + encodeURIComponent(id));
    var freshExp = fresh.experiment || fresh;
    var ctrl = freshExp.control || {};
    var dirBody = {
      idempotencyKey: nextKey(),
      kind: kind || "resume",
      expectedTaskVersion: typeof ctrl.taskVersion === "number" ? ctrl.taskVersion : 1,
      expectedControlVersion: typeof ctrl.controlVersion === "number" ? ctrl.controlVersion : 0
    };
    if (decisionRef) dirBody.decisionRef = decisionRef;
    var dirRes = await api("POST", "/api/experiments/" + encodeURIComponent(id) + "/directions", dirBody);
    if (dirRes && dirRes.experiment) upsertRun(dirRes.experiment);
    if ((kind || "resume") === "resume" && dirRes && dirRes.receipt && dirRes.receipt.receiptRef) {
      var contRes = await api("POST", "/api/experiments/" + encodeURIComponent(id) + "/continue", {
        idempotencyKey: nextKey(),
        expectedVersion: (dirRes.experiment && dirRes.experiment.version) || (freshExp.version + 1),
        directionRef: dirRes.receipt.receiptRef
      });
      if (contRes && contRes.experiment) upsertRun(contRes.experiment);
    }
    state.error = null;
    await refreshActive();
  }

  async function submitDecision(run, choice) {
    try {
      var id = runIdOf(run);
      var app = run._approval || {};
      var decision = choice === "approved" || choice === "approve" ? "approve" : "reject";
      setStatus("Submitting...", "warn");
      var decided = await api("POST", "/api/experiments/" + encodeURIComponent(id) + "/decision", {
        idempotencyKey: nextKey(),
        presentationDigest: app.presentationDigest || "",
        expectedVersion: app.presentationVersion || app.version || 1,
        decision: decision
      });
      await resumeAndContinue(run, decided && decided.eventRef, decision === "approve" ? "resume" : "end");
    } catch (err) {
      state.error = err.message;
      setStatus("Error", "err");
      await refreshActive();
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
      state.compareResult = await api("POST", "/api/comparisons", {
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
  function renderIde() {
    var isIde = state.viewMode === "ide";
    var shell = byId("app-shell");
    var idePane = byId("ide-pane");
    var expWrap = byId("ide-explorer-wrap");
    var mChat = byId("btn-mode-chat");
    var mIde = byId("btn-mode-ide");
    if (shell) shell.classList.toggle("is-ide", isIde);
    if (idePane) idePane.classList.toggle("hidden", !isIde);
    if (expWrap) expWrap.classList.toggle("hidden", !isIde);
    if (mChat) mChat.classList.toggle("primary", !isIde);
    if (mIde) mIde.classList.toggle("primary", isIde);
    if (!isIde) return;

    var run = activeRun();
    var expList = byId("ide-explorer-list");
    if (expList) {
      clear(expList);
      var files = [
        { id: "workspace/overview", label: (state.repositoryIds[0] || "python-repo") + "/overview.md" },
        { id: "run/milestones", label: "agent/milestones.log" },
        { id: "run/approval", label: "agent/approval-gate.json" },
        { id: "run/report", label: "agent/evaluation-report.json" }
      ];
      files.forEach(function (f) {
        var b = el("button", "nav-item" + (state.ideFile === f.id ? " active" : ""), f.label);
        b.type = "button";
        b.addEventListener("click", function () {
          state.ideFile = f.id;
          state.ideTab = f.id === "run/milestones" ? "log" : (f.id === "run/report" ? "report" : "code");
          renderIde();
        });
        expList.appendChild(b);
      });
    }

    var tCode = byId("ide-tab-code");
    var tLog = byId("ide-tab-log");
    var tRep = byId("ide-tab-report");
    if (tCode) tCode.classList.toggle("primary", state.ideTab === "code");
    if (tLog) tLog.classList.toggle("primary", state.ideTab === "log");
    if (tRep) tRep.classList.toggle("primary", state.ideTab === "report");

    var crumb = byId("ide-file-crumb");
    var viewer = byId("ide-viewer");
    if (!viewer) return;
    if (crumb) crumb.textContent = state.ideFile;
    if (!run) {
      viewer.textContent = "# slop-loop IDE Workbench\n\nRepository: " + (state.repositoryIds[0] || "python-workspace") + "\nSample Cases: " + (state.catalog.map(function (c) { return c.caseId || c.id; }).join(", ") || "none") + "\n\nStart a task in the right panel to inspect live milestones, approval digests, and evaluation reports here.";
      return;
    }
    if (state.ideTab === "log") {
      var ms = Array.isArray(run.milestones) ? run.milestones : [];
      viewer.textContent = ms.length ? ms.map(function (m, i) {
        return "[" + (i + 1) + "] (" + (m.stage || m.outcome || "step") + ") " + (m.label || m.message || m.summary || "") + (m.detail ? "\n" + JSON.stringify(m.detail, null, 2) : "");
      }).join("\n\n") : "Waiting for execution milestones...";
    } else if (state.ideTab === "report") {
      viewer.textContent = run.workflowReport ? JSON.stringify(run.workflowReport, null, 2) : "Evaluation report will appear once the run completes.";
    } else if (state.ideFile === "run/approval") {
      viewer.textContent = run._approval ? JSON.stringify(run._approval, null, 2) : "No pending approval gate on this run.";
    } else {
      viewer.textContent = JSON.stringify({
        experimentId: runIdOf(run),
        status: run.status,
        version: run.version,
        bindings: run.bindings,
        taskId: run.taskId,
        runId: run.runId,
        workspaceId: run.workspaceId,
        usage: run.usage
      }, null, 2);
    }
  }
`;

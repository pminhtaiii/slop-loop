/**
 * Core state, theme, and API client script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_SCRIPT = String.raw`
  var THEME_KEY = "slop_workspace_theme";
  var TOKEN_KEY = "slop_workspace_token";
  var STAGES = ["Investigate", "Plan", "Approve", "Patch", "Verify", "Review", "Deliver"];
  var WF_INFO = {
    fix: {
      title: "What Python bug should slop-loop fix?",
      sub: "UC-03/04/05 (Live): Investigates the repo, proposes a fix plan for your approval, patches code, and verifies tests.",
      hint: "Select a sample case or describe a Python bug to run",
      btn: "Run Agent"
    },
    triage: {
      title: "Triage a GitHub Issue (UC-01)",
      sub: "Checks whether an issue has enough evidence, asks clarifying questions if needed, and assigns canonical triage labels.",
      hint: "Paste an issue title & body — ready to wire to UC-01 HTTP endpoint",
      btn: "Preview Triage"
    },
    rag: {
      title: "Ask Questions About the Codebase (UC-02)",
      sub: "Hybrid semantic + exact-symbol search over the Python repository with verified file and line citations.",
      hint: "Ask how a module or function works — ready to wire to UC-02 RAG endpoint",
      btn: "Preview Query"
    },
    review: {
      title: "Review Code & Pull Requests (UC-06)",
      sub: "Checks changes along two axes: coding standards compliance and feature specification alignment.",
      hint: "Describe a PR or diff to review — ready to wire to UC-06 Reviewer endpoint",
      btn: "Preview Review"
    }
  };

  var state = {
    theme: localStorage.getItem(THEME_KEY) || "obsidian",
    token: sessionStorage.getItem(TOKEN_KEY) || "",
    workflow: "fix",
    profileId: "uc03-controlled",
    repositoryIds: [],
    checkSetIds: [],
    catalog: [],
    runs: [],
    activeId: null,
    mode: "catalog",
    rightTab: "metrics",
    tokenOpen: false,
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
    state.theme = t;
    localStorage.setItem(THEME_KEY, t);
    document.documentElement.setAttribute("data-theme", t);
    var btns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("primary", btns[i].getAttribute("data-theme-btn") === t);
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
      setStatus(state.token ? "Connected" : "Token Needed", state.token ? "ok" : "warn");
      state.tokenOpen = !state.token;
      renderAll();
    } catch (err) {
      state.error = err.message;
      state.tokenOpen = true;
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
`;

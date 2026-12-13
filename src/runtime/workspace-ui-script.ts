/**
 * Core state, theme, and API client script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

import { WORKSPACE_UI_ROUTES } from './workspace-ui-routes.ts';

export const WORKSPACE_UI_SCRIPT = String.raw`
  var workspaceRoutes = ${JSON.stringify(WORKSPACE_UI_ROUTES)};
  function routeApi(name, params, body, extraHeaders) {
    var route = workspaceRoutes[name];
    var path = route.path.replace(/:([a-zA-Z]+)/g, function (_, key) { return encodeURIComponent(params[key]); });
    return api(route.method, path, body, extraHeaders);
  }
  var THEME_KEY = "slop_workspace_theme";
  var TOKEN_KEY = "slop_workspace_token";
  var RUNS_KEY = "slop_workspace_runs";
  var META_KEY = "slop_workspace_run_meta";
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
      title: "Review a Verified Repair",
      sub: "Reviews run after verification in the repair workflow. This workspace can inspect saved reviews; direct review is unavailable.",
      placeholder: "Start a repair workflow to request an admitted review.",
      btn: "Check Review Availability"
    },
    recovery: {
      title: "Local Tasks & Saved Reviews",
      sub: "Inspect this workspace's local tasks and saved review observations. These controls do not pause or resume console experiments.",
      placeholder: "",
      btn: "Refresh"
    }
  };

  var state = {
    theme: localStorage.getItem(THEME_KEY) || "obsidian",
    token: sessionStorage.getItem(TOKEN_KEY) || "",
    bgUrl: localStorage.getItem(BG_KEY) || "",
    bgDim: Number(localStorage.getItem(DIM_KEY) || "72"),
    bgBlur: Number(localStorage.getItem(BLUR_KEY) || "12"),
    workflow: "fix",
    profileId: "uc03-controlled",
    modelName: "Controlled",
    repositoryIds: [],
    customRepos: [],
    selectedRepo: "",
    selectedBranch: "workspace",
    currentBranch: "",
    repoMenuOpen: false,
    branchMenuOpen: false,
    bugOptionsOpen: false,
    atMenuOpen: false,
    repoSearch: "",
    branches: [],
    workspaceFiles: [],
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
    reviewResult: null,
    reviewLoading: false,
    reviewSeq: 0,
    uc04Status: null,
    uc04RecoverResult: null,
    uc04TaskActionResult: null,
    uc04StatusSeq: 0,
    uc04ActionSeq: 0,
    uc02Seq: 0,
    uc02SessionId: null,
    uc02SessionVersion: 1,
    uc02Repo: null,
    uc02TaskId: null,
    uc02TurnId: null,
    uc02PendingOpId: null,
    uc02Loading: false,
    uc02Result: null,
    uc01Seq: 0,
    uc01Loading: false,
    uc01Result: null,
    error: null,
    pollTimer: null
  };

  function activeRepoName() {
    return state.selectedRepo || state.repositoryIds[0] || "python-workspace";
  }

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

  async function api(method, path, body, extraHeaders) {
    var headers = authHeaders(body !== undefined);
    if (extraHeaders) Object.assign(headers, extraHeaders);
    var opts = { method: method, headers: headers };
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
    var show = tone === "err" || tone === "warn";
    pill.textContent = text;
    pill.className = "pill" + (tone ? " " + tone : "") + (show ? "" : " hidden");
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

  function loadRunMeta() {
    try {
      var raw = JSON.parse(localStorage.getItem(META_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function saveRunMeta(meta) {
    try { localStorage.setItem(META_KEY, JSON.stringify(meta)); } catch (_) {}
  }

  function runLabel(r) {
    var id = runIdOf(r);
    var meta = loadRunMeta();
    return (meta[id] && meta[id].name) || id.slice(0, 14);
  }

  function isRunPinned(id) {
    var meta = loadRunMeta();
    return Boolean(meta[id] && meta[id].pinned);
  }

  function togglePinRun(id) {
    var meta = loadRunMeta();
    var cur = meta[id] || {};
    meta[id] = Object.assign({}, cur, { pinned: !cur.pinned });
    saveRunMeta(meta);
    renderHistory();
  }

  function renameRun(id, nextName) {
    var trimmed = (nextName || "").trim();
    if (!trimmed) return;
    var meta = loadRunMeta();
    meta[id] = Object.assign({}, meta[id] || {}, { name: trimmed.slice(0, 40) });
    saveRunMeta(meta);
    renderHistory();
  }

  function deleteRun(id) {
    state.runs = state.runs.filter(function (r) { return runIdOf(r) !== id; });
    if (state.activeId === id) {
      state.activeId = state.runs[0] ? runIdOf(state.runs[0]) : null;
    }
    var meta = loadRunMeta();
    delete meta[id];
    saveRunMeta(meta);
    saveRunIds();
    renderAll();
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

  function applyWorkspaceMeta(info) {
    if (!info || typeof info !== "object") return;
    if (typeof info.currentBranch === "string" && info.currentBranch) {
      state.currentBranch = info.currentBranch;
    }
    if (Array.isArray(info.branches) && info.branches.length) {
      state.branches = info.branches;
      if (state.branches.indexOf(state.selectedBranch) === -1) {
        state.selectedBranch = state.currentBranch && state.branches.indexOf(state.currentBranch) !== -1 ? state.currentBranch : state.branches[0];
      }
    }
    if (Array.isArray(info.files) && info.files.length) {
      state.workspaceFiles = info.files;
    }
  }

  async function loadCatalog() {
    try {
      var res = await routeApi("catalog", {});
      if (res.profileId) state.profileId = res.profileId;
      if (res.model || res.requestedModel) state.modelName = res.model || res.requestedModel;
      state.repositoryIds = Array.isArray(res.repositoryIds) ? res.repositoryIds : [];
      state.checkSetIds = Array.isArray(res.checkSetIds) ? res.checkSetIds : [];
      state.catalog = Array.isArray(res.cases) ? res.cases : [];
      state.error = null;
      setStatus("Connected", "ok");
      try {
        var saved = JSON.parse(sessionStorage.getItem(RUNS_KEY) || "null");
        if (saved && Array.isArray(saved.ids) && !state.runs.length) {
          state.runs = saved.ids.map(function (id) { return { id: id, status: "loading" }; });
          state.activeId = saved.activeId || saved.ids[0] || null;
        }
      } catch (_) {}
      routeApi("status", {}).then(function (ucInfo) {
        applyWorkspaceMeta(ucInfo);
        renderAll();
      }).catch(function () {});
      renderAll();
      if (state.activeId) await refreshActive();
    } catch (err) {
      try {
        var ucRes = await routeApi("status", {});
        applyWorkspaceMeta(ucRes);
        state.error = null;
        setStatus("Ready", "ok");
      } catch (_) {
        state.error = err.message;
        if (!state.token || err.status === 401 || String(err.message).indexOf("TOKEN") !== -1 || String(err.message).indexOf("admission refused") !== -1) {
          state.tokenOpen = true;
        }
        setStatus("Offline", "err");
      }
      renderAll();
    }
  }

  async function refreshActive() {
    if (!state.activeId) return;
    try {
      var res = await routeApi("experiment", { id: state.activeId });
      var detail = res.experiment || res;
      if (detail.status === "waiting-approval") {
        try {
          detail._approval = await routeApi("approval", { id: state.activeId });
        } catch (_) {}
      }
      upsertRun(detail);
      if (isTerminal(detail.status)) {
        var detailId = runIdOf(detail);
        for (var i = 0; i < state.runs.length; i++) {
          if (runIdOf(state.runs[i]) === detailId) {
            if (state.runs[i]._startedAtMs && !state.runs[i]._latencyMs) {
              state.runs[i]._latencyMs = Math.max(1, Date.now() - state.runs[i]._startedAtMs);
            }
            break;
          }
        }
      }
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
      var created = await routeApi("experiments", {}, {
        profileId: state.profileId,
        idempotencyKey: nextKey(),
        source: source
      });
      var exp = created.experiment || created;
      exp._startedAtMs = Date.now();
      if (label) exp._sourceLabel = label;
      upsertRun(exp);
      state.activeId = runIdOf(exp);
      state.error = null;
      renderAll();
      await refreshActive();
    } catch (err) {
      state.error = err.message;
      if (!state.token || err.status === 401 || String(err.message).indexOf("TOKEN") !== -1 || String(err.message).indexOf("admission refused") !== -1) state.tokenOpen = true;
      setStatus("Error", "err");
      renderAll();
    }
  }

  async function resumeAndContinue(run, decisionRef, kind) {
    var id = runIdOf(run);
    var fresh = await routeApi("experiment", { id: id });
    var freshExp = fresh.experiment || fresh;
    var ctrl = freshExp.control || {};
    var dirBody = {
      idempotencyKey: nextKey(),
      kind: kind || "resume",
      expectedTaskVersion: typeof ctrl.taskVersion === "number" ? ctrl.taskVersion : 1,
      expectedControlVersion: typeof ctrl.controlVersion === "number" ? ctrl.controlVersion : 0
    };
    if (decisionRef) dirBody.decisionRef = decisionRef;
    var dirRes = await routeApi("directions", { id: id }, dirBody);
    if (dirRes && dirRes.experiment) upsertRun(dirRes.experiment);
    if ((kind || "resume") === "resume" && dirRes && dirRes.receipt && dirRes.receipt.receiptRef) {
      var contRes = await routeApi("continue", { id: id }, {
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
      var decided = await routeApi("decision", { id: id }, {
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
      await routeApi("answers", { id: id }, {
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
      state.compareResult = await routeApi("comparisons", {}, {
        idempotencyKey: nextKey(),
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

  async function runUc06Review(promptText, gitRange) {
    if (state.reviewLoading) return;
    var reqSeq = ++state.reviewSeq;
    state.reviewLoading = true;
    state.reviewResult = null;
    state.error = null;
    setStatus("Reviewing...", "warn");
    renderAll();
    try {
      var trimmed = (promptText || "").trim();
      var looksLikeDiff = trimmed.indexOf("diff --git ") === 0 || (trimmed.indexOf("--- ") !== -1 && trimmed.indexOf("+++ ") !== -1 && trimmed.indexOf("@@ ") !== -1);
      var chosenRange = (gitRange || "").trim() || (state.selectedBranch && state.selectedBranch !== "workspace" && state.selectedBranch !== state.currentBranch ? state.selectedBranch : undefined);
      var payload = looksLikeDiff
        ? { diff: trimmed }
        : { criteria: trimmed || undefined, gitRange: chosenRange };
      var res = await routeApi("review", {}, payload);
      if (reqSeq !== state.reviewSeq) return;
      state.reviewResult = res;
      setStatus("Review Done", "ok");
    } catch (err) {
      if (reqSeq !== state.reviewSeq) return;
      state.error = err.message;
      setStatus("Error", "err");
    } finally {
      if (reqSeq === state.reviewSeq) {
        state.reviewLoading = false;
        renderAll();
      }
    }
  }

  async function loadUc04Status() {
    var seq = ++state.uc04StatusSeq;
    state.error = null;
    try {
      var res = await routeApi("status", {});
      if (seq !== state.uc04StatusSeq) return;
      state.uc04Status = res;
      setStatus("Connected", "ok");
    } catch (err) {
      if (seq !== state.uc04StatusSeq) return;
      state.error = err.message;
    }
    renderAll();
  }

  async function recoverUc04Review(rec) {
    state.error = null;
    state.uc04RecoverResult = null;
    try {
      state.uc04RecoverResult = await routeApi("recover", {}, {
        taskId: rec.binding.taskId,
        workspaceId: rec.binding.workspaceId,
        repositoryId: rec.binding.repositoryId,
        headRevisionDigest: rec.binding.headRevisionDigest,
        diffDigest: rec.binding.diffDigest,
        expectedAuthority: rec.authority
      });
    } catch (err) {
      state.error = err.message;
    }
    renderAll();
  }

  async function runUc04TaskAction(taskId, action) {
    var seq = ++state.uc04ActionSeq;
    state.error = null;
    state.uc04TaskActionResult = null;
    try {
      var res = await routeApi("taskAction", { taskId: taskId, action: action }, {});
      if (seq !== state.uc04ActionSeq) return;
      state.uc04TaskActionResult = res;
      await loadUc04Status();
    } catch (err) {
      if (seq !== state.uc04ActionSeq) return;
      state.error = err.message;
      renderAll();
    }
  }
`;

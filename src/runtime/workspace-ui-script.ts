/**
 * Core state, theme, and API client script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

import { WORKSPACE_UI_ACTIONS_SCRIPT } from './workspace-ui-actions.ts';
import { WORKSPACE_UI_ROUTES } from './workspace-ui-routes.ts';

const WORKSPACE_UI_CORE_SCRIPT = String.raw`
  var workspaceRoutes = ${JSON.stringify(WORKSPACE_UI_ROUTES)};
  function routeApi(name, params, body, extraHeaders) {
    var route = workspaceRoutes[name];
    var path = route.path.replace(/:([a-zA-Z]+)/g, function (_, key) { return encodeURIComponent(params[key]); });
    if (name === "files") path += "?path=" + encodeURIComponent(params.path);
    return api(route.method, path, body, extraHeaders);
  }
  var THEME_KEY = "slop_workspace_theme";
  var TOKEN_KEY = "slop_workspace_token";
  var RUNS_KEY = "slop_workspace_runs";
  var UC_HIST_KEY = "slop_workspace_uc_history";
  var externalTriage = typeof triageTarget !== "undefined" && triageTarget && triageTarget.id !== "workspace";
  var triageKey = externalTriage ? UC_HIST_KEY + ":" + triageTarget.id : UC_HIST_KEY;

  function readHistory(key) {
    try {
      var arr = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(arr) ? arr.filter(function(item) {
        return item && typeof item.id === "string" && typeof item.title === "string" &&
          ["triage","rag","review"].indexOf(item.workflow) !== -1;
      }) : [];
    } catch (_) { return []; }
  }

  function isTriage(item) { return item.workflow === "triage"; }
  function isShared(item) { return !isTriage(item); }
  function loadHistory() {
    var shared = readHistory(UC_HIST_KEY);
    if (!externalTriage) return shared;
    return shared.filter(isShared).concat(readHistory(triageKey).filter(isTriage))
      .sort(function(a,b){ return Date.parse(b.at) - Date.parse(a.at); });
  }
  var META_KEY = "slop_workspace_run_meta";
  var BG_KEY = "slop_workspace_bg";
  var DIM_KEY = "slop_workspace_dim";
  var BLUR_KEY = "slop_workspace_blur";
  var THEMES = ["obsidian", "slate", "paper"];
  var STAGES = ["Investigate", "Plan", "Approve", "Patch", "Verify", "Review", "Deliver"];
  var WF_INFO = {
    fix: {
      title: "What Python bug should we fix?",
      sub: "Investigates the repository, proposes a repair plan for approval, patches files, and verifies tests.",
      placeholder: "Describe the Python bug, expected behavior, and constraints... (type @ to mention a file)",
      btn: "Run Agent"
    },
    triage: {
      title: "Triage a GitHub Issue",
      sub: "Evaluates issue clarity, identifies missing reproduction details, and recommends triage labels.",
      placeholder: "Paste the issue title and body to triage...",
      btn: "Run Triage"
    },
    rag: {
      title: "Ask Questions About the Codebase",
      sub: "Searches the repository semantically and by symbol with verified file and line citations.",
      placeholder: "Ask how a module, class, or function works...",
      btn: "Ask Agent"
    },
    review: {
      title: "Review a Verified Repair",
      sub: "Runs admitted post-verification reviews or inspects saved review observations from local storage.",
      placeholder: "Optional review criteria, or paste a unified diff...",
      btn: "Check Review"
    },
    recovery: {
      title: "Saved Sessions & Local Evidence",
      sub: "Inspect durable task checkpoints and saved review observations stored in this workspace.",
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
    bgFileName: "",
    workflow: "fix",
    drafts: { fix: "", triage: "", rag: "", review: "", recovery: "" },
    hostMode: "checking",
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
    ucHistory: loadHistory(),
    activeId: null,
    activeUcHistId: null,
    selectedUcHistory: null,
    rightTab: "metrics",
    fileSearch: "",
    filePreview: null,
    artifactPreviews: {},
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
    uc02ClarificationId: null,
    uc02PendingOpId: null,
    uc02Loading: false,
    uc02Result: null,
    uc02LastQuestion: "",
    uc01Seq: 0,
    uc01Loading: false,
    uc01Result: null,
    uc01LastIssue: "",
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
    var fileLabel = byId("bg-file-name");
    if (layer) layer.style.backgroundImage = state.bgUrl ? "url(" + state.bgUrl + ")" : "none";
    document.body.classList.toggle("has-bg", Boolean(state.bgUrl));
    if (dimEl) dimEl.style.opacity = String(state.bgDim / 100);
    document.documentElement.style.setProperty("--glass-blur", state.bgBlur + "px");
    if (dimVal) dimVal.textContent = state.bgDim + "%";
    if (blurVal) blurVal.textContent = state.bgBlur + "px";
    if (fileLabel) fileLabel.textContent = state.bgFileName || (state.bgUrl ? "Custom image active" : "No image selected");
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
      var code = (data.error && data.error.code) || (typeof data.error === "string" ? data.error : "");
      var msg = (data.error && data.error.message) || (typeof data.error === "string" ? data.error : "") || data.message || ("HTTP " + res.status);
      var err = new Error(msg);
      err.status = res.status;
      err.code = code;
      throw err;
    }
    return data.result !== undefined ? data.result : data;
  }

  function setStatus(text, tone) {
    var pill = byId("conn-pill");
    if (!pill) return;
    pill.textContent = text;
    pill.className = "btn sm" + (tone ? " " + tone : "");
  }

  function isAuthFailure(err) {
    if (!err) return false;
    return err.status === 401 || err.code === "OPERATOR_TOKEN_REQUIRED" || String(err.message).indexOf("TOKEN") !== -1 || String(err.message).indexOf("admission refused") !== -1;
  }

  function isUpstreamUnavailable(err) {
    if (!err) return false;
    return err.status === 503 || err.code === "UPSTREAM_UNCONFIGURED" || err.code === "REVIEW_ROUTE_UNCONFIGURED";
  }

  function formatFriendlyError(err) {
    if (!err) return null;
    if (err.code === "UPSTREAM_UNCONFIGURED") {
      return "Live agent execution is unavailable in standalone mode (--standalone). Start the UI with --host <config> or --target <url> to enable Fix Bug, Triage Issue, and Ask Codebase, or use Saved Sessions for local inspection.";
    }
    if (err.code === "REVIEW_ROUTE_UNCONFIGURED") {
      return "Direct review dispatch is unavailable in standalone mode. Connect an admitted UC-03 host (--host / --target), or inspect saved review evidence in Saved Sessions.";
    }
    return err.message;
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

  function saveUcHistory(workflow) {
    try {
      var items = state.ucHistory;
      var key = UC_HIST_KEY;
      if (externalTriage && workflow === "triage") {
        key = triageKey;
        items = items.filter(isTriage);
      } else if (externalTriage) {
        items = items.filter(isShared).concat(readHistory(key).filter(isTriage));
      }
      localStorage.setItem(key, JSON.stringify(items, function(k,v){ return k === "preview" && this.repository ? undefined : v; }));
    } catch (_) {}
  }

  function recordUcHistory(workflow, title, data) {
    if (!title && !data) return;
    var item = {
      id: "uc-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
      workflow: workflow,
      title: String(title || workflow).slice(0, 60),
      status: (data && data.status) || "done",
      at: new Date().toISOString(),
      data: data
    };
    state.ucHistory.unshift(item);
    var same = state.ucHistory.filter(function(h){return !externalTriage || isTriage(h) === isTriage(item);});
    if (same.length > 20) state.ucHistory.splice(state.ucHistory.indexOf(same[20]),1);
    state.activeUcHistId = item.id;
    saveUcHistory(workflow);
  }

  function deleteUcHistory(id) {
    var removed = state.ucHistory.find(function(h){return h.id === id;});
    state.ucHistory = state.ucHistory.filter(function (h) { return h.id !== id; });
    if (state.activeUcHistId === id) {
      state.activeUcHistId = null;
      state.selectedUcHistory = null;
    }
    if(removed) saveUcHistory(removed.workflow);
    renderAll();
  }

  async function previewFile(filePath, targetLine) {
    var cleanPath = String(filePath || "").replace(/\\/g, "/").trim();
    if (!cleanPath) return;
    state.rightTab = "files";
    state.inspectorOpen = true;
    state.filePreview = { path: cleanPath, loading: true, targetLine: targetLine || 0, lines: [], lineCount: 0, error: null };
    renderRightPane();
    try {
      var res = await routeApi("files", { path: cleanPath });
      state.filePreview = {
        path: res.path || cleanPath,
        loading: false,
        targetLine: targetLine || 0,
        lines: Array.isArray(res.lines) ? res.lines : [],
        lineCount: res.lineCount || 0,
        truncated: Boolean(res.truncated),
        error: null
      };
    } catch (err) {
      state.filePreview = { path: cleanPath, loading: false, targetLine: targetLine || 0, lines: [], lineCount: 0, error: err.message };
    }
    renderRightPane();
    var hl = document.querySelector(".code-line.hl");
    if (hl && hl.scrollIntoView) hl.scrollIntoView({ block: "center" });
  }

  async function inspectArtifact(artifactId) {
    if (!artifactId) return;
    state.artifactPreviews[artifactId] = { loading: true, text: "", error: null };
    renderFeed();
    try {
      var res = await routeApi("artifact", { id: artifactId });
      var txt = (res.mediaType ? res.mediaType + "\n" : "") + (res.text || JSON.stringify(res, null, 2));
      state.artifactPreviews[artifactId] = { loading: false, text: txt, error: null };
    } catch (err) {
      state.artifactPreviews[artifactId] = { loading: false, text: "", error: err.message };
    }
    renderFeed();
  }
`;

export const WORKSPACE_UI_SCRIPT = `${WORKSPACE_UI_CORE_SCRIPT}\n${WORKSPACE_UI_ACTIONS_SCRIPT}`;

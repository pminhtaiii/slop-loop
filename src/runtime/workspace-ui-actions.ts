/**
 * Run lifecycle, comparison, UC-04 recovery, and UC-06 review API actions
 * for Coding Agent Studio. Runs inside the single IIFE wrapper.
 */

export const WORKSPACE_UI_ACTIONS_SCRIPT = String.raw`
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
      state.hostMode = "connected";
      if (res.profileId) state.profileId = res.profileId;
      if (res.model || res.requestedModel) state.modelName = res.model || res.requestedModel;
      state.repositoryIds = Array.isArray(res.repositoryIds) ? res.repositoryIds : [];
      state.checkSetIds = Array.isArray(res.checkSetIds) ? res.checkSetIds : [];
      state.catalog = Array.isArray(res.cases) ? res.cases : [];
      state.error = null;
      setStatus("Live Host", "ok");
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
      if (isAuthFailure(err)) {
        state.hostMode = "offline";
        state.error = null;
        state.tokenOpen = Boolean(state.token);
        setStatus(state.token ? "Auth Required" : "Connect Token", state.token ? "err" : "warn");
        renderAll();
        return;
      }
      try {
        var ucRes = await routeApi("status", {});
        applyWorkspaceMeta(ucRes);
        state.uc04Status = ucRes;
        state.hostMode = "standalone";
        state.error = null;
        setStatus("Local", "");
      } catch (ucErr) {
        state.hostMode = "offline";
        state.error = ucErr.message || err.message;
        if (isAuthFailure(ucErr) || !state.token) state.tokenOpen = true;
        setStatus("Offline", "err");
      }
      renderAll();
    }
  }

  // Restore an earlier action failure after a temporary read notice recovers.
  var activePollNotice = null;
  var refreshVersions = Object.create(null);
  var nextRefreshVersion = 0;

  async function refreshActive() {
    if (state.pollTimer) clearTimeout(state.pollTimer);
    state.pollTimer = null;
    var requestedId = state.activeId;
    if (!requestedId) return;
    var requestVersion = ++nextRefreshVersion;
    var versions = refreshVersions[requestedId] || (refreshVersions[requestedId] = { requested: 0, applied: 0 });
    versions.requested = requestVersion;
    function isCurrentRead() {
      return state.activeId === requestedId && versions.requested === requestVersion;
    }
    var detail = null;
    try {
      var res = await routeApi("experiment", { id: requestedId });
      if (!isCurrentRead()) return;
      detail = res.experiment || res;
      if (detail.status === "waiting-approval") {
        detail._approval = null;
        detail._approval = await routeApi("approval", { id: requestedId });
        if (!isCurrentRead()) return;
      }
      upsertRun(detail);
      versions.applied = requestVersion;
      if (activePollNotice) {
        if (state.error === activePollNotice.message) state.error = activePollNotice.previousError;
        activePollNotice = null;
      }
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
      setStatus(detail.status === "completed" ? "Completed" : "Live Host", "ok");
      renderAll();
      if (!isTerminal(detail.status)) schedulePoll();
    } catch (err) {
      var run = state.runs.find(function (r) { return runIdOf(r) === requestedId; });
      // A failed older read cannot withdraw consent from a newer healthy read.
      if (run && versions.applied <= requestVersion) run._approval = null;
      if (!isCurrentRead()) return;
      if (err && err.status === 404 && !detail) {
        state.runs = state.runs.filter(function (r) { return runIdOf(r) !== requestedId; });
        state.activeId = state.runs[0] ? runIdOf(state.runs[0]) : null;
        saveRunIds();
      } else {
        if (!activePollNotice || state.error !== activePollNotice.message) {
          activePollNotice = { previousError: state.error };
        }
        activePollNotice.message = formatFriendlyError(err);
        state.error = activePollNotice.message;
        setStatus("Read Failed", "err");
        if (run && !isTerminal(run.status) && !isAuthFailure(err) && (!err.status || (err.status >= 500 && err.status < 600))) schedulePoll();
      }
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
      var startedAtMs = Date.now();
      var created = await routeApi("experiments", {}, {
        profileId: state.profileId,
        idempotencyKey: nextKey(),
        source: source
      });
      var exp = created.experiment || created;
      exp._startedAtMs = startedAtMs;
      if (label) exp._sourceLabel = label;
      upsertRun(exp);
      state.activeId = runIdOf(exp);
      state.error = null;
      renderAll();
      await refreshActive();
    } catch (err) {
      state.error = formatFriendlyError(err);
      if (isAuthFailure(err)) {
        state.tokenOpen = true;
        setStatus("Auth Required", "err");
      } else if (isUpstreamUnavailable(err)) {
        state.hostMode = "standalone";
        setStatus("Local", "");
      } else {
        setStatus("Error", "err");
      }
      renderAll();
    }
  }

  async function resumeAndContinue(run, decisionRef, kind, feedback) {
    var id = runIdOf(run);
    var fresh = await routeApi("experiment", { id: id });
    var freshExp = fresh.experiment || fresh;
    var ctrl = freshExp.control || {};
    if (!Number.isSafeInteger(ctrl.taskVersion) || ctrl.taskVersion < 1 || !Number.isSafeInteger(ctrl.controlVersion) || ctrl.controlVersion < 0) {
      throw new Error("Current task control is unavailable; reload before continuing.");
    }
    var dirBody = {
      idempotencyKey: nextKey(),
      kind: kind || "resume",
      expectedTaskVersion: ctrl.taskVersion,
      expectedControlVersion: ctrl.controlVersion
    };
    if (decisionRef) dirBody.decisionRef = decisionRef;
    if (feedback) dirBody.feedback = feedback;
    var dirRes = await routeApi("directions", { id: id }, dirBody);
    if (dirRes && dirRes.experiment) upsertRun(dirRes.experiment);
    if ((kind || "resume") !== "end" && dirRes && dirRes.receipt && dirRes.receipt.receiptRef) {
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
      var presentation = app.presentation || app;
      var digest = presentation.presentationDigest;
      var version = presentation.requestVersion || app.presentationVersion || app.version;
      if (typeof digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(version) || version < 1) {
        throw new Error("Reload the current approval before deciding.");
      }
      var decision = choice === "approved" || choice === "approve" ? "approve" : "reject";
      setStatus("Submitting...", "warn");
      var decided = await routeApi("decision", { id: id }, {
        idempotencyKey: nextKey(),
        presentationDigest: digest,
        expectedVersion: version,
        decision: decision
      });
      if (decision === "approve" && decided.outcome === "ok" && decided.eventRef) {
        await resumeAndContinue(run, decided.eventRef, "resume");
      } else {
        await refreshActive();
      }
    } catch (err) {
      activePollNotice = null;
      state.error = formatFriendlyError(err);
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
      state.error = formatFriendlyError(err);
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
    state.selectedUcHistory = null;
    state.activeUcHistId = null;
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
      if (res && res.model) state.modelName = res.model;
      recordUcHistory("review", trimmed || chosenRange || "Working tree diff", res);
      setStatus("Review Done", "ok");
    } catch (err) {
      if (reqSeq !== state.reviewSeq) return;
      state.error = formatFriendlyError(err);
      if (isUpstreamUnavailable(err)) setStatus("Local", "");
      else if (isAuthFailure(err)) { state.tokenOpen = true; setStatus("Auth Required", "err"); }
      else setStatus("Error", "err");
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
      applyWorkspaceMeta(res);
      setStatus(state.hostMode === "connected" ? "Live Host" : "Local", state.hostMode === "connected" ? "ok" : "");
    } catch (err) {
      if (seq !== state.uc04StatusSeq) return;
      state.error = formatFriendlyError(err);
      if (isAuthFailure(err)) { state.tokenOpen = true; setStatus("Auth Required", "err"); }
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
      state.error = formatFriendlyError(err);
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
      state.error = formatFriendlyError(err);
      renderAll();
    }
  }
`;

/**
 * Right-pane Inspector rendering script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_INSPECTOR_SCRIPT = String.raw`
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
`;

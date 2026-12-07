/**
 * Reusable UI widgets (Diff viewer, Markdown/JSON report exporter, Stepper)
 * for the slop-loop Coding Agent Studio. Runs inside the single IIFE wrapper.
 */

export const WORKSPACE_UI_WIDGETS_SCRIPT = String.raw`
  function renderRepoPicker() {
    var btn = byId("btn-repo-picker");
    var branchBtn = byId("btn-branch-picker");
    var menu = byId("repo-menu");
    var branchMenu = byId("branch-menu");
    var list = byId("repo-list");
    var branchList = byId("branch-list");
    var current = activeRepoName();
    if (btn) btn.textContent = current + " ▾";
    if (branchBtn) branchBtn.textContent = "branch: " + state.selectedBranch + " ▾";
    if (menu) menu.classList.toggle("hidden", !state.repoMenuOpen);
    if (branchMenu) branchMenu.classList.toggle("hidden", !state.branchMenuOpen);
    if (branchList) {
      clear(branchList);
      state.branches.forEach(function (br) {
        var bItem = el("button", "nav-item" + (br === state.selectedBranch ? " active" : ""));
        bItem.type = "button";
        bItem.appendChild(el("span", "mono", br));
        if (br === state.selectedBranch) bItem.appendChild(el("span", null, "✓"));
        bItem.addEventListener("click", function () {
          state.selectedBranch = br;
          state.branchMenuOpen = false;
          renderRepoPicker();
        });
        branchList.appendChild(bItem);
      });
    }
    if (!list) return;
    clear(list);
    var all = [];
    state.repositoryIds.concat(state.customRepos).forEach(function (r) {
      if (r && all.indexOf(r) === -1) all.push(r);
    });
    if (!all.length) all.push(current);
    var q = (state.repoSearch || "").toLowerCase();
    all
      .filter(function (r) {
        return !q || r.toLowerCase().indexOf(q) !== -1;
      })
      .forEach(function (r) {
        var item = el("button", "nav-item" + (r === current ? " active" : ""));
        item.type = "button";
        item.appendChild(el("span", "mono", r));
        if (r === current) item.appendChild(el("span", null, "✓"));
        item.addEventListener("click", function () {
          state.selectedRepo = r;
          state.repoMenuOpen = false;
          renderAll();
        });
        list.appendChild(item);
      });
  }

  function renderCatalog() {
    renderRepoPicker();
    renderSampleChips(true);
  }

  function renderSampleChips(show) {
    var chips = byId("sample-chips");
    if (!chips) return;
    clear(chips);
    if (!show) return;
    state.catalog.forEach(function (c) {
      var cid = c.caseId || c.id;
      var btn = el("button", "chip-btn", cid + (c.title ? " — " + c.title : ""));
      btn.type = "button";
      btn.addEventListener("click", function () {
        launchRun({ kind: "catalog", caseIds: [cid] }, "Sample Case: " + cid);
      });
      chips.appendChild(btn);
    });
  }

  function renderQuickPrompts(show) {
    var box = byId("quick-prompts");
    if (!box) return;
    clear(box);
    box.classList.toggle("hidden", !show);
    if (!show) return;
    var samples = [
      "Fix failing pytest in auth module",
      "Trace off-by-one bug in @src/parser.py",
      "Add null guard in @src/worker.py"
    ];
    samples.forEach(function (txt) {
      var b = el("button", "chip-btn", txt);
      b.type = "button";
      b.addEventListener("click", function () {
        var p = byId("main-prompt");
        if (p) {
          p.value = txt;
          p.focus();
        }
      });
      box.appendChild(b);
    });
  }

  function renderHistory() {
    var box = byId("history-list");
    if (!box) return;
    clear(box);
    if (!state.runs.length) {
      box.appendChild(el("div", "crumb", "No runs yet. Pick a quick task or enter a prompt to start."));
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

  function renderDiffBox(parent, rawText) {
    var box = el("div", "diff-box");
    String(rawText).split("\n").forEach(function (line) {
      var cls = "diff-line";
      if (line.indexOf("+") === 0 && line.indexOf("+++") !== 0) cls += " diff-add";
      else if (line.indexOf("-") === 0 && line.indexOf("---") !== 0) cls += " diff-del";
      else if (line.indexOf("@@") === 0 || line.indexOf("diff ") === 0) cls += " diff-hunk";
      box.appendChild(el("div", cls, line || " "));
    });
    parent.appendChild(box);
  }

  function downloadFile(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function exportReportMd(run) {
    var id = runIdOf(run);
    var lines = ["# slop-loop Run Report: " + id, "", "- Status: " + (run.status || "unknown"), "- Model: " + (run.model || state.modelName || "Controlled")];
    if (run.usage) lines.push("- Tokens: " + (run.usage.tokensConsumed || 0) + " ($" + (run.usage.costUsd || 0) + ")");
    lines.push("", "## Steps");
    (run.milestones || []).forEach(function (m, i) {
      lines.push((i + 1) + ". [" + (m.stage || m.outcome || "step") + "] " + (m.label || m.message || m.summary || ""));
    });
    if (run.workflowReport) {
      lines.push("", "## Evaluation Report", "\x60\x60\x60json", JSON.stringify(run.workflowReport, null, 2), "\x60\x60\x60");
    }
    downloadFile("slop-loop-" + id.slice(0, 12) + ".md", lines.join("\n"), "text/markdown;charset=utf-8");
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
      if (idx < doneCount) cls += " done";
      else if (idx === doneCount && run.status !== "failed") cls += " active";
      bar.appendChild(el("span", cls, (idx + 1) + ". " + name));
    });
    if (!isTerminal(run.status)) {
      var stopBtn = el("button", "btn sm danger", "Stop");
      stopBtn.type = "button";
      stopBtn.style.marginLeft = "auto";
      stopBtn.addEventListener("click", function () {
        resumeAndContinue(run, undefined, "end").catch(function (err) {
          state.error = err.message;
          renderAll();
        });
      });
      bar.appendChild(stopBtn);
    }
  }

  function renderCompareOutput(cmpOut) {
    clear(cmpOut);
    if (!state.compareResult) {
      cmpOut.textContent = "Select two runs to compare.";
      return;
    }
    if (state.compareResult.error) {
      cmpOut.textContent = "Compare error: " + state.compareResult.error;
      return;
    }
    var r = state.compareResult;
    var tbl = el("table", "cmp-table");
    var thead = document.createElement("thead");
    var hr = document.createElement("tr");
    hr.appendChild(el("th", null, "Metric"));
    hr.appendChild(el("th", null, "Baseline"));
    hr.appendChild(el("th", null, "Candidate"));
    thead.appendChild(hr);
    tbl.appendChild(thead);
    var tbody = document.createElement("tbody");
    var rows = [
      ["Verdict", (r.baselineOutcome || (r.baseline && r.baseline.outcome) || "—"), (r.candidateOutcome || (r.candidate && r.candidate.outcome) || r.verdict || "—")],
      ["Regression", "—", String(r.regressed !== undefined ? r.regressed : (r.regression || "none"))],
      ["Compatible", "—", String(r.comparable !== undefined ? r.comparable : "yes")]
    ];
    rows.forEach(function (pair) {
      var tr = document.createElement("tr");
      tr.appendChild(el("td", null, pair[0]));
      tr.appendChild(el("td", "mono", pair[1]));
      tr.appendChild(el("td", "mono", pair[2]));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    cmpOut.appendChild(tbl);
    var det = el("details", "usage-details");
    det.appendChild(el("summary", null, "Raw Comparison JSON"));
    det.appendChild(el("pre", "codebox", JSON.stringify(r, null, 2)));
    cmpOut.appendChild(det);
  }
  function bindPromptShortcuts(mainPrompt, atMenu, sendBtn) {
    if (!mainPrompt) return;
    mainPrompt.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (sendBtn) sendBtn.click();
      }
    });
    mainPrompt.addEventListener("input", function () {
      if (!atMenu) return;
      var v = mainPrompt.value;
      var pos = mainPrompt.selectionStart || v.length;
      var slice = v.slice(0, pos);
      var m = /(?:^|\s)@([^\s]*)$/.exec(slice);
      if (!m) {
        atMenu.classList.add("hidden");
        return;
      }
      var q = m[1].toLowerCase();
      var hits = state.workspaceFiles.filter(function (f) { return f.toLowerCase().indexOf(q) !== -1; });
      clear(atMenu);
      if (!hits.length) {
        atMenu.classList.add("hidden");
        return;
      }
      hits.forEach(function (f) {
        var item = el("button", "nav-item mono", "@" + f);
        item.type = "button";
        item.addEventListener("click", function () {
          var before = slice.slice(0, slice.length - m[1].length);
          var after = v.slice(pos);
          mainPrompt.value = before + f + " " + after;
          atMenu.classList.add("hidden");
          mainPrompt.focus();
        });
        atMenu.appendChild(item);
      });
      atMenu.classList.remove("hidden");
    });
  }
`;

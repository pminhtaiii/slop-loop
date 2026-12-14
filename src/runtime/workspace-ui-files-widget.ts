/**
 * Files preview, diff viewer, exporters, stepper, comparison table, and prompt shortcuts
 * for the slop-loop Coding Agent Studio. Runs inside the single IIFE wrapper.
 */

export const WORKSPACE_UI_FILES_WIDGET_SCRIPT = String.raw`
  function renderFilesTab() {
    var listEl = byId("file-list");
    var previewEl = byId("file-preview");
    if (!listEl) return;
    clear(listEl);
    var q = (state.fileSearch || "").toLowerCase();
    var hits = state.workspaceFiles.filter(function (f) {
      return !q || f.toLowerCase().indexOf(q) !== -1;
    }).slice(0, 60);
    if (!hits.length) {
      listEl.appendChild(el("div", "crumb", state.workspaceFiles.length ? "No matching files." : "No tracked files loaded."));
    } else {
      hits.forEach(function (f) {
        var isCur = state.filePreview && state.filePreview.path === f;
        var item = el("button", "nav-item" + (isCur ? " active" : ""));
        item.type = "button";
        item.title = f;
        item.appendChild(el("span", "mono", f));
        item.addEventListener("click", function () { previewFile(f, 0); });
        listEl.appendChild(item);
      });
    }
    if (!previewEl) return;
    clear(previewEl);
    var fp = state.filePreview;
    if (!fp) {
      previewEl.classList.add("hidden");
      return;
    }
    previewEl.classList.remove("hidden");
    var head = el("div", "msg-head");
    head.appendChild(el("span", "mono", fp.path + (fp.lineCount ? " (" + fp.lineCount + " lines)" : "")));
    var acts = el("div", "top-actions");
    var mentionBtn = el("button", "hist-act", "+ @mention");
    mentionBtn.type = "button";
    mentionBtn.addEventListener("click", function () {
      if (state.workflow === "recovery") {
        state.workflow = "fix";
        renderAll();
      }
      var p = byId("main-prompt");
      if (p) {
        var prefix = p.value && !/\s$/.test(p.value) ? " " : "";
        p.value += prefix + "@" + fp.path + " ";
        state.drafts[state.workflow] = p.value;
        p.focus();
      }
    });
    var copyBtn = el("button", "hist-act", "Copy path");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fp.path).catch(function () {});
      }
    });
    acts.appendChild(mentionBtn);
    acts.appendChild(copyBtn);
    head.appendChild(acts);
    previewEl.appendChild(head);
    if (fp.loading) {
      previewEl.appendChild(el("div", "crumb", "Loading file preview..."));
      return;
    }
    if (fp.error) {
      previewEl.appendChild(el("div", "crumb", "Error: " + fp.error));
      return;
    }
    var viewer = el("div", "code-viewer");
    (fp.lines || []).forEach(function (lineText, idx) {
      var ln = idx + 1;
      var row = el("div", "code-line" + (fp.targetLine && ln === fp.targetLine ? " hl" : ""));
      row.appendChild(el("span", "code-ln", String(ln)));
      row.appendChild(el("span", null, lineText || " "));
      viewer.appendChild(row);
    });
    previewEl.appendChild(viewer);
    if (fp.truncated) {
      previewEl.appendChild(el("div", "crumb", "Preview truncated at 600 lines."));
    }
  }

  function renderDiffBox(parent, rawText) {
    var box = el("div", "diff-box");
    var rawLines = String(rawText).split("\n");
    var adds = 0;
    var dels = 0;
    rawLines.forEach(function (line) {
      if (line.indexOf("+") === 0 && line.indexOf("+++") !== 0) adds++;
      else if (line.indexOf("-") === 0 && line.indexOf("---") !== 0) dels++;
    });
    if (adds || dels) {
      var stats = el("div", "diff-stats");
      stats.appendChild(el("span", "diff-stat-add", "+" + adds + " additions"));
      stats.appendChild(el("span", "diff-stat-del", "-" + dels + " deletions"));
      box.appendChild(stats);
    }
    rawLines.forEach(function (line) {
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
    var milestones = Array.isArray(run.milestones) ? run.milestones : [];
    var completedKinds = ["investigation_completed", "plan_proposed", "plan_approved", "patch_applied", "verification_completed", "review_completed", "task_completed"];
    var done = completedKinds.map(function () { return false; });
    milestones.forEach(function (item) {
      var stage = completedKinds.indexOf(item.kind);
      if (stage === -1) return;
      done[stage] = item.outcome === "success" || (item.kind === "plan_proposed" && item.outcome === "info");
      for (var next = stage + 1; next < done.length; next++) done[next] = false;
    });
    var firstPending = done.indexOf(false);
    STAGES.forEach(function (name, idx) {
      var cls = "step-chip";
      if (done[idx]) cls += " done";
      else if (idx === firstPending && !isTerminal(run.status)) cls += " active";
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
    renderRawJsonToggle(cmpOut, "Raw Comparison JSON", r);
  }

  function bindPromptShortcuts(mainPrompt, atMenu, sendBtn) {
    if (!mainPrompt) return;
    mainPrompt.addEventListener("keydown", function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (sendBtn) sendBtn.click();
      } else if (e.key === "Escape" && atMenu) {
        atMenu.classList.add("hidden");
      }
    });
    mainPrompt.addEventListener("input", function () {
      state.drafts[state.workflow] = mainPrompt.value;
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
      var hits = state.workspaceFiles.filter(function (f) { return f.toLowerCase().indexOf(q) !== -1; }).slice(0, 12);
      clear(atMenu);
      if (!hits.length) {
        atMenu.classList.add("hidden");
        return;
      }
      hits.forEach(function (f) {
        var item = el("button", "nav-item mono", "@" + f);
        item.type = "button";
        item.title = f;
        item.addEventListener("click", function () {
          var before = slice.slice(0, slice.length - m[1].length);
          var after = v.slice(pos);
          mainPrompt.value = before + f + " " + after;
          state.drafts[state.workflow] = mainPrompt.value;
          atMenu.classList.add("hidden");
          mainPrompt.focus();
        });
        atMenu.appendChild(item);
      });
      var rect = mainPrompt.getBoundingClientRect();
      atMenu.classList.toggle("open-down", rect.top < 260);
      atMenu.classList.remove("hidden");
    });
  }
`;

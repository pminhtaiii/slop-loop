/**
 * Reusable UI widgets (Rich text/code renderer, Diff viewer, Exporters, Stepper, Popovers)
 * for the slop-loop Coding Agent Studio. Runs inside the single IIFE wrapper.
 */

import { WORKSPACE_UI_FILES_WIDGET_SCRIPT } from './workspace-ui-files-widget.ts';

const WORKSPACE_UI_CORE_WIDGETS_SCRIPT = String.raw`
  function appendTriageCitation(card,entry,label) {
      var location = entry.repository;
      if (location && typeof entry.preview === "string" && entry.preview) {
        var details = el("details");
        details.appendChild(el("summary", "mono", label));
        details.appendChild(el("pre", "mono", entry.preview.split(/\r?\n/).map(function(line,i){return (location.startLine+i)+"  "+line;}).join("\n")));
        card.appendChild(details);
      } else card.appendChild(el("div", null, label + (location ? " · Reload session for preview" : "")));
  }

  function appendInlineRich(parent, text) {
    var parts = String(text).split(/(\`[^\`]+\`|\*\*[^*]+\*\*)/g);
    parts.forEach(function (part) {
      if (!part) return;
      if (part.charAt(0) === "\`" && part.charAt(part.length - 1) === "\`" && part.length >= 2) {
        parent.appendChild(el("code", "inline-code", part.slice(1, -1)));
      } else if (part.indexOf("**") === 0 && part.lastIndexOf("**") === part.length - 2 && part.length >= 4) {
        parent.appendChild(el("strong", null, part.slice(2, -2)));
      } else {
        parent.appendChild(document.createTextNode(part));
      }
    });
  }

  function makeCopyBtn(textToCopy, label) {
    var copyBtn = el("button", "hist-act", label || "Copy");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(textToCopy || "")).then(function () {
          copyBtn.textContent = "Copied";
          setTimeout(function () { copyBtn.textContent = label || "Copy"; }, 1200);
        }).catch(function () {});
      }
    });
    return copyBtn;
  }

  function makeDigestRow(parent, digest) {
    var digRow = el("div", "msg-head crumb-meta");
    digRow.appendChild(el("span", "crumb mono", "digest: " + digest));
    digRow.appendChild(makeCopyBtn(digest, "Copy"));
    parent.appendChild(digRow);
  }

  function makeCodeBlock(codeText, lang) {
    var wrap = el("div", "code-wrap");
    var bar = el("div", "code-bar");
    bar.appendChild(el("span", "mono", lang || "code"));
    bar.appendChild(makeCopyBtn(codeText, "Copy"));
    wrap.appendChild(bar);
    wrap.appendChild(el("pre", "codebox", codeText));
    return wrap;
  }

  function renderRichText(parent, rawText) {
    var box = el("div", "rich-text");
    var lines = String(rawText || "").replace(/\r\n/g, "\n").split("\n");
    var i = 0;
    var listEl = null;
    var listType = "";
    function flushList() {
      if (listEl) {
        box.appendChild(listEl);
        listEl = null;
        listType = "";
      }
    }
    while (i < lines.length) {
      var line = lines[i];
      if (line.indexOf("\`\`\`") === 0) {
        flushList();
        var lang = line.slice(3).trim();
        var buf = [];
        i++;
        while (i < lines.length && lines[i].indexOf("\`\`\`") !== 0) {
          buf.push(lines[i]);
          i++;
        }
        box.appendChild(makeCodeBlock(buf.join("\n"), lang));
        i++;
        continue;
      }
      var trimmed = line.trim();
      if (!trimmed) {
        flushList();
        i++;
        continue;
      }
      var hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        flushList();
        box.appendChild(el(hMatch[1].length <= 2 ? "h3" : "h4", null, hMatch[2]));
        i++;
        continue;
      }
      var ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
      if (ulMatch) {
        if (listType !== "ul") {
          flushList();
          listEl = document.createElement("ul");
          listType = "ul";
        }
        var li = document.createElement("li");
        appendInlineRich(li, ulMatch[1]);
        listEl.appendChild(li);
        i++;
        continue;
      }
      var olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
      if (olMatch) {
        if (listType !== "ol") {
          flushList();
          listEl = document.createElement("ol");
          listType = "ol";
        }
        var oli = document.createElement("li");
        appendInlineRich(oli, olMatch[1]);
        listEl.appendChild(oli);
        i++;
        continue;
      }
      flushList();
      var p = document.createElement("p");
      appendInlineRich(p, trimmed);
      box.appendChild(p);
      i++;
    }
    flushList();
    parent.appendChild(box);
  }

  function renderRawJsonToggle(parent, label, data) {
    var det = el("details", "usage-details");
    det.appendChild(el("summary", null, label || "Raw JSON"));
    det.appendChild(el("pre", "codebox", JSON.stringify(data, null, 2)));
    parent.appendChild(det);
  }

  function renderRepoPicker() {
    var btn = byId("btn-repo-picker");
    var branchBtn = byId("btn-branch-picker");
    var menu = byId("repo-menu");
    var branchMenu = byId("branch-menu");
    var list = byId("repo-list");
    var branchList = byId("branch-list");
    var bound = state.workflow === "triage" && typeof triageTarget !== "undefined" && triageTarget;
    if(btn) btn.disabled = Boolean(bound);
    if(branchBtn) branchBtn.disabled = Boolean(bound);
    if(bound) {
      if(btn) btn.textContent = bound.name;
      if(branchBtn) branchBtn.textContent = "local snapshot";
      if(menu) menu.classList.add("hidden");
      if(branchMenu) branchMenu.classList.add("hidden");
      return;
    }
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
        bItem.title = br;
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
        item.title = r;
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
    if (!state.catalog.length) {
      chips.appendChild(el("div", "crumb", state.hostMode === "standalone" ? "Available when connected to --host or --target." : "No catalog cases loaded."));
      return;
    }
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
    var byWorkflow = {
      fix: [
        "Fix failing pytest in auth module",
        "Trace off-by-one bug in @src/parser.py",
        "Add null guard in @src/worker.py"
      ],
      triage: [
        "Crash when config file is empty\nSteps: run CLI with empty config.yaml -> KeyError",
        "API returns 500 on expired session token"
      ],
      rag: [
        "How does the UC-05 approval gate verify digests?",
        "Where are durable task checkpoints persisted?",
        "Explain the UC-03 repair pipeline stages"
      ],
      review: [
        "Review uncommitted changes for error handling and edge cases",
        "Check security boundaries in HEAD~1..HEAD"
      ]
    };
    var samples = show ? (byWorkflow[state.workflow] || []) : [];
    box.classList.toggle("hidden", !samples.length);
    if (!samples.length) return;
    samples.forEach(function (txt) {
      var label = txt.split("\n")[0];
      var b = el("button", "chip-btn", label);
      b.type = "button";
      b.addEventListener("click", function () {
        var p = byId("main-prompt");
        if (p) {
          p.value = txt;
          state.drafts[state.workflow] = txt;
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
    var localTasks = (state.uc04Status && Array.isArray(state.uc04Status.tasks)) ? state.uc04Status.tasks : [];
    if (!state.runs.length && !state.ucHistory.length && !localTasks.length) {
      box.appendChild(el("div", "crumb", "No runs yet. Pick a prompt or test case to start."));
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
        state.selectedUcHistory = null;
        state.activeUcHistId = null;
        state.workflow = "fix";
        state.inspectorOpen = true;
        var shell = byId("app-shell");
        if (shell && typeof window !== "undefined" && window.innerWidth <= 960) {
          shell.classList.add("sidebar-collapsed");
        }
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

    state.ucHistory.forEach(function (h) {
      var row = el("div", "hist-row");
      var btn = el("button", "nav-item" + (h.id === state.activeUcHistId && !state.activeId ? " active" : ""));
      btn.type = "button";
      btn.title = h.title;
      var main = el("span", "nav-item-main");
      main.appendChild(el("span", "hist-sub", h.workflow));
      main.appendChild(el("span", null, h.title));
      btn.appendChild(main);
      btn.addEventListener("click", function () {
        state.activeId = null;
        state.activeUcHistId = h.id;
        state.selectedUcHistory = h;
        state.workflow = h.workflow;
        state.error = null;
        var shell = byId("app-shell");
        if (shell && typeof window !== "undefined" && window.innerWidth <= 960) {
          shell.classList.add("sidebar-collapsed");
        }
        renderAll();
      });
      var acts = el("div", "hist-actions");
      var delBtn = el("button", "hist-act", "Del");
      delBtn.type = "button";
      delBtn.addEventListener("click", function (e) { e.stopPropagation(); deleteUcHistory(h.id); });
      acts.appendChild(delBtn);
      row.appendChild(btn);
      row.appendChild(acts);
      box.appendChild(row);
    });

    if (localTasks.length) {
      localTasks.forEach(function (t) {
        var row = el("div", "hist-row");
        var btn = el("button", "nav-item");
        btn.type = "button";
        btn.title = t.goal || t.taskId;
        var main = el("span", "nav-item-main");
        main.appendChild(el("span", "hist-sub", "task"));
        main.appendChild(el("span", "mono", t.taskId));
        btn.appendChild(main);
        btn.appendChild(el("span", "pill", t.status));
        btn.addEventListener("click", function () {
          state.activeId = null;
          state.workflow = "recovery";
          loadUc04Status();
        });
        row.appendChild(btn);
        box.appendChild(row);
      });
    }
  }
`;

export const WORKSPACE_UI_WIDGETS_SCRIPT = `${WORKSPACE_UI_CORE_WIDGETS_SCRIPT}\n${WORKSPACE_UI_FILES_WIDGET_SCRIPT}`;

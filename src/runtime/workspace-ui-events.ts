/**
 * DOM event bindings & initialization script fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */
import { bugInputFromComposer } from './workspace-ui-bug-input.ts';

export const WORKSPACE_UI_EVENTS_SCRIPT = String.raw`
  ${bugInputFromComposer.toString()}
  function bindEvents() {
    var shell = byId("app-shell");
    if (shell && typeof window !== "undefined" && window.innerWidth <= 960) {
      shell.classList.add("sidebar-collapsed");
      autoCollapsedOnMobile = true;
    }

    var openTheme = byId("btn-open-theme");
    var closeTheme = byId("btn-close-theme");
    if (openTheme) openTheme.addEventListener("click", function () { state.themeOpen = true; renderRightPane(); });
    if (closeTheme) closeTheme.addEventListener("click", function () { state.themeOpen = false; renderRightPane(); });

    var themeBtns = document.querySelectorAll("[data-theme-btn]");
    for (var i = 0; i < themeBtns.length; i++) {
      themeBtns[i].addEventListener("click", function (e) {
        applyTheme(e.currentTarget.getAttribute("data-theme-btn"));
      });
    }

    var bgFile = byId("bg-file");
    if (bgFile) {
      bgFile.addEventListener("change", function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        state.bgFileName = file.name || "Custom image";
        var reader = new FileReader();
        reader.onload = function () {
          state.bgUrl = typeof reader.result === "string" ? reader.result : "";
          try { localStorage.setItem(BG_KEY, state.bgUrl); } catch (_) {}
          applyWallpaper();
        };
        reader.readAsDataURL(file);
      });
    }
    var dimRange = byId("bg-dim-range");
    var blurRange = byId("bg-blur-range");
    if (dimRange) {
      dimRange.value = String(state.bgDim);
      dimRange.addEventListener("input", function () {
        state.bgDim = Number(dimRange.value);
        localStorage.setItem(DIM_KEY, String(state.bgDim));
        applyWallpaper();
      });
    }
    if (blurRange) {
      blurRange.value = String(state.bgBlur);
      blurRange.addEventListener("input", function () {
        state.bgBlur = Number(blurRange.value);
        localStorage.setItem(BLUR_KEY, String(state.bgBlur));
        applyWallpaper();
      });
    }
    var clearBg = byId("btn-clear-bg");
    if (clearBg) {
      clearBg.addEventListener("click", function () {
        state.bgUrl = "";
        state.bgFileName = "";
        localStorage.removeItem(BG_KEY);
        if (bgFile) bgFile.value = "";
        applyWallpaper();
      });
    }

    var wfBtns = document.querySelectorAll("[data-wf]");
    for (var j = 0; j < wfBtns.length; j++) {
      wfBtns[j].addEventListener("click", function (e) {
        var promptEl = byId("main-prompt");
        if (promptEl) state.drafts[state.workflow] = promptEl.value;
        state.workflow = e.currentTarget.getAttribute("data-wf");
        state.activeId = null;
        state.activeUcHistId = null;
        state.selectedUcHistory = null;
        state.previewMsg = null;
        state.error = null;
        state.repoMenuOpen = false;
        state.branchMenuOpen = false;
        if (shell && typeof window !== "undefined" && window.innerWidth <= 960) {
          shell.classList.add("sidebar-collapsed");
        }
        if (state.workflow === "recovery") {
          loadUc04Status();
          return;
        }
        renderAll();
      });
    }

    var newBtn = byId("btn-new-task");
    if (newBtn) {
      newBtn.addEventListener("click", function () {
        state.activeId = null;
        state.activeUcHistId = null;
        state.selectedUcHistory = null;
        state.previewMsg = null;
        state.error = null;
        state.uc01Result = null;
        state.uc01LastIssue = "";
        state.uc02Result = null;
        state.uc02LastQuestion = "";
        state.uc02PendingOpId = null;
        state.reviewResult = null;
        state.drafts[state.workflow] = "";
        var promptEl = byId("main-prompt");
        if (promptEl) promptEl.value = "";
        if (shell && typeof window !== "undefined" && window.innerWidth <= 960) {
          shell.classList.add("sidebar-collapsed");
        }
        renderAll();
      });
    }

    var closeTok = byId("btn-close-token");
    if (closeTok) closeTok.addEventListener("click", function () { state.tokenOpen = false; renderRightPane(); });
    var connPill = byId("conn-pill");
    if (connPill) {
      connPill.addEventListener("click", function () { state.tokenOpen = true; renderRightPane(); });
    }

    var telToggle = byId("btn-toggle-telemetry");
    var telClose = byId("btn-close-telemetry");
    if (telToggle) telToggle.addEventListener("click", function () { state.inspectorOpen = !state.inspectorOpen; renderRightPane(); });
    if (telClose) telClose.addEventListener("click", function () { state.inspectorOpen = false; renderRightPane(); });

    var sideToggle = byId("btn-toggle-sidebar");
    if (sideToggle) {
      sideToggle.addEventListener("click", function () {
        autoCollapsedOnMobile = false;
        if (shell) shell.classList.toggle("sidebar-collapsed");
        syncDrawerBackdrop();
      });
    }
    var backdrop = byId("drawer-backdrop");
    if (backdrop) {
      backdrop.addEventListener("click", function () {
        if (shell) shell.classList.add("sidebar-collapsed");
        state.inspectorOpen = false;
        renderRightPane();
      });
    }
    if (typeof window !== "undefined") {
      window.addEventListener("resize", syncDrawerBackdrop);
    }

    var sendBtn = byId("btn-send");
    var repoBtn = byId("btn-repo-picker");
    var branchBtn = byId("btn-branch-picker");
    var optBtn = byId("btn-bug-options");
    var mainPrompt = byId("main-prompt");
    var atMenu = byId("at-menu");
    bindPromptShortcuts(mainPrompt, atMenu, sendBtn);
    if (branchBtn) {
      branchBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        state.branchMenuOpen = !state.branchMenuOpen;
        state.repoMenuOpen = false;
        renderRepoPicker();
      });
    }
    if (optBtn) {
      optBtn.addEventListener("click", function () {
        state.bugOptionsOpen = !state.bugOptionsOpen;
        renderComposer();
      });
    }
    var repoSearch = byId("repo-search");
    var customRepoInput = byId("custom-repo-input");
    var addRepoBtn = byId("btn-add-repo");
    if (repoBtn) {
      repoBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        state.repoMenuOpen = !state.repoMenuOpen;
        state.branchMenuOpen = false;
        renderRepoPicker();
        if (state.repoMenuOpen && repoSearch) repoSearch.focus();
      });
    }
    if (repoSearch) {
      repoSearch.addEventListener("input", function () {
        state.repoSearch = repoSearch.value;
        renderRepoPicker();
      });
    }
    function commitCustomRepo() {
      var repoInput = byId("bug-repo");
      var typed = (customRepoInput && customRepoInput.value.trim()) || (repoInput && repoInput.value.trim());
      if (!typed) {
        if (customRepoInput) customRepoInput.focus();
        return;
      }
      if (state.customRepos.indexOf(typed) === -1) state.customRepos.push(typed);
      state.selectedRepo = typed;
      if (customRepoInput) customRepoInput.value = "";
      state.repoMenuOpen = false;
      renderAll();
    }
    if (addRepoBtn) addRepoBtn.addEventListener("click", commitCustomRepo);
    if (customRepoInput) {
      customRepoInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          commitCustomRepo();
        }
      });
    }

    document.addEventListener("click", function (e) {
      var t = e.target;
      var rMenu = byId("repo-menu");
      var bMenu = byId("branch-menu");
      if (state.repoMenuOpen && rMenu && !rMenu.contains(t) && t !== repoBtn) {
        state.repoMenuOpen = false;
        renderRepoPicker();
      }
      if (state.branchMenuOpen && bMenu && !bMenu.contains(t) && t !== branchBtn) {
        state.branchMenuOpen = false;
        renderRepoPicker();
      }
      if (atMenu && !atMenu.classList.contains("hidden") && !atMenu.contains(t) && t !== mainPrompt) {
        atMenu.classList.add("hidden");
      }
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      var changed = false;
      if (state.repoMenuOpen) { state.repoMenuOpen = false; changed = true; }
      if (state.branchMenuOpen) { state.branchMenuOpen = false; changed = true; }
      if (state.tokenOpen) { state.tokenOpen = false; changed = true; }
      if (state.themeOpen) { state.themeOpen = false; changed = true; }
      if (atMenu && !atMenu.classList.contains("hidden")) atMenu.classList.add("hidden");
      if (changed) renderAll();
    });

    if (sendBtn) {
      sendBtn.addEventListener("click", function () {
        var promptEl = byId("main-prompt");
        var txt = promptEl ? promptEl.value.trim() : "";
        function clearComposer() {
          if (promptEl) promptEl.value = "";
          state.drafts[state.workflow] = "";
        }
        if (state.workflow === "review") {
          var rangeEl = byId("review-range");
          clearComposer();
          runUc06Review(txt, rangeEl ? rangeEl.value : "");
          return;
        }
        if (state.workflow === "recovery") return void loadUc04Status();
        if (state.workflow === "rag") {
          clearComposer();
          return void askCodebase(txt);
        }
        if (state.workflow === "triage") {
          clearComposer();
          return void triageIssue(txt);
        }
        if (state.workflow !== "fix") {
          state.previewMsg = { head: "Workflow • " + state.workflow, title: "Preview", body: txt || "(empty)" };
          renderFeed();
          return;
        }
        if (!txt) return;
        var cmdEl = byId("bug-cmd");
        var repoEl = byId("bug-repo");
        var repoVal = repoEl ? repoEl.value.trim() : "";
        var observed = byId("bug-observed").value.trim();
        var expected = byId("bug-expected").value.trim();
        var criteria = byId("bug-acceptance").value.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
        var constraints = byId("bug-constraints").value.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
        if (repoVal) constraints.push("User reference (context only): " + repoVal);
        if (!observed || !expected || !criteria.length || !cmdEl.value.trim()) {
          state.bugOptionsOpen = true;
          state.error = "Provide observed behavior, expected behavior, reproduction command and acceptance criteria in Options.";
          renderAll();
          byId(!observed ? "bug-observed" : !expected ? "bug-expected" : !criteria.length ? "bug-acceptance" : "bug-cmd").focus();
          return;
        }
        var targetRepo = state.repositoryIds.indexOf(activeRepoName()) !== -1 ? activeRepoName() : (state.repositoryIds[0] || "repo-1");
        clearComposer();
        launchRun({
          kind: "bug",
          repositoryId: targetRepo,
          checkSetId: state.checkSetIds[0] || "checks-1",
          bugInput: {
            goal: txt,
            observedBehavior: observed,
            expectedBehavior: expected,
            reproduction: cmdEl.value.trim(),
            acceptanceCriteria: criteria,
            constraints: constraints
          }
        }, repoVal ? (txt + " (" + repoVal + ")") : txt);
      });
    }

    var tokInput = byId("token-input");
    var tokBtn = byId("btn-save-token");
    if (tokInput) tokInput.value = state.token;
    if (tokBtn && tokInput) {
      tokBtn.addEventListener("click", function () {
        state.token = tokInput.value.trim();
        sessionStorage.setItem(TOKEN_KEY, state.token);
        state.tokenOpen = false;
        renderRightPane();
        loadCatalog();
      });
      tokInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          tokBtn.click();
        }
      });
    }

    var tMetrics = byId("tab-btn-metrics");
    var tFiles = byId("tab-btn-files");
    var tCompare = byId("tab-btn-compare");
    var fileSearch = byId("file-search");
    if (tMetrics) tMetrics.addEventListener("click", function () { state.rightTab = "metrics"; renderRightPane(); });
    if (tFiles) tFiles.addEventListener("click", function () { state.rightTab = "files"; renderRightPane(); });
    if (tCompare) tCompare.addEventListener("click", function () { state.rightTab = "compare"; renderRightPane(); });
    if (fileSearch) {
      fileSearch.addEventListener("input", function () {
        state.fileSearch = fileSearch.value;
        renderFilesTab();
      });
    }

    var cmpBtn = byId("btn-run-compare");
    if (cmpBtn) cmpBtn.addEventListener("click", runCompare);
  }

  applyTheme(state.theme);
  applyWallpaper();
  bindEvents();
  renderAll();
  loadCatalog();
`;

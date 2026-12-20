/**
 * Studio stream and workflow state.
 * Keeps credentials in memory only, detaches readers cleanly on switch, and forbids status polling.
 */

import { CONVERSATION_FEEDBACK_VI } from './workspace-ui-03-feedback.ts';
import { CONVERSATION_AUTO } from './workspace-ui-conversation-auto.ts';
import { CONVERSATION_TARGETS } from './workspace-ui-conversation-targets.ts';
import { CONVERSATION_STREAM } from './workspace-ui-conversation-stream.ts';
import { TASK_CONVERSATION_SCRIPT } from './studio-conversation.ts';
import { CONVERSATION_TRIAGE_SCRIPT } from './workspace-ui-conversation-triage.ts';
import { CONVERSATION_QUESTIONS_SCRIPT } from './workspace-ui-conversation-questions.ts';
import { CONVERSATION_STEPS } from './workspace-ui-conversation-steps.ts';
import { CONVERSATION_REPAIR_SCRIPT } from './workspace-ui-conversation-repair.ts';
import { WORKSPACE_UI_ROUTES } from './workspace-ui-routes.ts';

export const CONVERSATION_UI_SCRIPT = String.raw`(function () {
  var routes = ${JSON.stringify(WORKSPACE_UI_ROUTES)};
  var VALID_KINDS = { started: true, progress: true, waiting: true, completed: true, failed: true };
  var RETRY_DELAYS_MS = [1000, 2000, 4000];
  var SILENCE_TIMEOUT_MS = 45000;
  var memToken = typeof window !== "undefined" && typeof window.__studioOperatorToken === "string" ? window.__studioOperatorToken : "";
  var streamGeneration = 0;
  var activeAbort = null;
  var retryTimer = null;
  var silenceTimer = null;
  var sliceHandlers = {};

  function initialState(workflow) {
    return {
      workflow: workflow,
      statusLabel: "Ready",
      error: null,
      streamBroken: false,
      pendingSubmit: false,
      activities: {},
      recovery: {}, review: {}, approval: {},
      questions: {
        generation: 0,
        sessionId: null,
        sessionVersion: 0,
        taskId: null,
        turnId: null,
        repositoryId: "",
        expired: false,
        draft: "",
        turns: [],
        pendingActivityId: null,
        lastResult: null,
      },
      repair: {
        generation: 0,
        experimentId: null,
        experiment: null,
        approval: null,
        pendingActivityId: null,
        targetRepo: "",
        bugText: "",
        failingCheck: "",
        observedText: "",
        expectedText: "",
        decisionSubmitting: false,
        supersededAlert: null,
      },
    };
  }
  var state = initialState((typeof document !== "undefined" && document.body && document.body.getAttribute("data-initial-wf")) || "questions");

  function byId(id) {
    return typeof document !== "undefined" ? document.getElementById(id) : null;
  }

  function clearEl(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function h(tag, className, text) {
    var el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function setStatus(label) {
    if (state.workflow === "repair" && label.startsWith("Running (")) label = "Waiting for an update";
    state.statusLabel = label;
    var badge = byId("conv-status-badge");
    if (badge) {
      badge.setAttribute("role", "status");
      badge.setAttribute("aria-live", "polite");
      badge.textContent = displayStatus(label);
    }
  }

  function routeUrl(name, params) {
    var r = routes[name];
    if (!r) throw new Error("Unknown route: " + name);
    var p = r.path.replace(/:([a-zA-Z]+)/g, function (_, k) {
      return encodeURIComponent(params && params[k] !== undefined ? String(params[k]) : "");
    });
    return { method: r.method, path: p };
  }

  async function apiCall(name, params, body, extraHeaders) {
    var spec = routeUrl(name, params);
    var hdrs = Object.assign({}, extraHeaders || {});
    if (memToken) hdrs["x-operator-token"] = memToken;
    if (spec.method === "POST") hdrs["Content-Type"] = "application/json";
    var res = await fetch(spec.path, {
      method: spec.method,
      headers: hdrs,
      body: spec.method === "POST" ? JSON.stringify(body || {}) : undefined,
    });
    var text = await res.text();
    var parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch (_) {
      parsed = null;
    }
    if (!res.ok) {
      var code = parsed && parsed.error && (parsed.error.code || parsed.error);
      var msg = (parsed && parsed.error && parsed.error.message) || (typeof code === "string" ? code : "HTTP_" + res.status);
      var err = new Error(String(msg));
      err.status = res.status;
      err.code = typeof code === "string" ? code : "HTTP_" + res.status;
      err.payload = parsed;
      err.safeMessage = formatSafeError(msg, res.status, err.code);
      throw err;
    }
    return parsed && Object.prototype.hasOwnProperty.call(parsed, "result") ? parsed.result : parsed;
  }

${CONVERSATION_FEEDBACK_VI}
${CONVERSATION_TARGETS}
${CONVERSATION_AUTO}
${CONVERSATION_STREAM}
${CONVERSATION_STEPS}

  function renderActivityDetails(container, activityId, openByDefault) {
    var rec = activityId ? state.activities[activityId] : null;
    if (rec && state.workflow === "repair" && !state.repair.inspectOnly) return renderRepairSteps(container,rec,activityId);
    if (!rec || !rec.events.length) return;
    var details = document.createElement("details");
    details.className = "conv-activity";
    details.setAttribute("data-activity", activityId);
    var answered = state.workflow === "questions" && rec.terminal && !openByDefault;
    if (answered) details.classList.add("rag-progress");
    if ((answered ? rec.showReport : rec.expanded) ?? (openByDefault || !rec.terminal)) details.setAttribute("open", "");
    details.addEventListener("toggle", function () {
      if (details.isConnected) {
        if (answered) rec.showReport = details.open;
        else rec.expanded = details.open;
      }
    });
    var sum = h("summary", null, rec.terminal ? (rec.events.length + " bước · " + displayKind(rec.events[rec.events.length - 1].kind)) : "Đang xử lý… (" + rec.events.length + " bước)");
    if (answered) sum.textContent="Chi tiết · "+rec.events.length+" bước";
    details.appendChild(sum);
    rec.events.forEach(function (ev) {
      var row = h("div", "conv-log");
      var badge = h("span", ev.kind === "failed" ? "bad" : "ok", ev.kind === "failed" ? "×" : "✓");
      row.appendChild(badge);
      row.appendChild(h("span", null, ev.stage + ": " + ev.summary));
      details.appendChild(row);
    });
    container.appendChild(details);
  }

${TASK_CONVERSATION_SCRIPT}
  var taskForm = byId("task-form"), approvalForm = byId("approval-form");
  var tasks = taskForm && bindTasks(taskForm);
  function isTask(name) { return name === "review" || name === "recovery"; }

  function selectRepair(id) {
    var previous=state.repair;
    ++previous.generation;
    detachStream();
    state.repair=initialState("repair").repair;
    if(previous.catalog){
      state.repair.catalog=previous.catalog;
      state.repair.catalogLoaded=true;
      state.repair.targetRepo=previous.targetRepo;
      state.repair.checkSetId=previous.checkSetId;
    }
    state.pendingSubmit=state.streamBroken=false;
    state.error=null;
    clearEl(byId("conv-slice-fields"));
    byId("conv-prompt-input").value="";
    setStatus("Ready");
    if(id){
      state.repair.experimentId=id;
      void sliceHandlers.repair.inspect(ctx,id);
    }else{
      renderAll();
      byId("conv-prompt-input").focus();
    }
  }

  function switchWorkflow(wf, inspectOnly) {
    if (wf === state.workflow && !state.repair.inspectOnly) return;
    if(state.workflow==="repair")sliceHandlers.repair.cancelDescription(ctx);
    if(state.workflow==="questions")cancelAuto();
    detachStream();
    if (tasks && isTask(state.workflow)) tasks.reset();
    var prev = state[state.workflow], next = state[wf] || {};
    var prompt = byId("conv-prompt-input");
    if(state.workflow==="triage"){
      clearEl(byId("conv-slice-fields"));
      byId("conv-submit-btn").textContent="Gửi";
    }else if(state.workflow==="questions"||state.workflow==="repair"){
      prev.draft = prev.intake?"":prompt && prompt.value;
      prev.blocked = state.streamBroken || state.pendingSubmit || Boolean(prev.busy);
      ++prev.generation;
    }
    if(prev.inspectOnly){
      // Late inspection receipts must never attach to the regular repair.
      ctx.state={workflow:null,repair:prev};
      ctx=state.savedContext;
      state.savedContext=null;
      state.repair=state.savedRepair;
      state.savedRepair=null;
      next=state[wf];
    }
    if(inspectOnly){
      state.savedContext=ctx;
      ctx=makeContext();
      state.savedRepair=state.repair;
      next=state.repair=initialState("repair").repair;
    }
    if(prompt){
      prompt.oninput = null;
      prompt.required = prompt.disabled = false;
      prompt.value = next.draft || "";
      prompt.setAttribute("aria-label","Yêu cầu hội thoại");
    }
    prev.error = state.error;
    prev.statusLabel = state.statusLabel;
    state.workflow = wf;
    state.repair.inspectOnly = Boolean(inspectOnly);
    setStatus(inspectOnly ? "Inspecting approval" : next.statusLabel || "Ready");
    if(prev===state.repair||prev.inspectOnly)prev.approval=null;
    state.questions.pendingActivityId = null;
    state.error = inspectOnly ? null : next.error || null;
    state.streamBroken = Boolean(next.blocked);
    state.pendingSubmit = Boolean(next.admitting);
    if (tasks && isTask(wf)) tasks.select(wf);
    if (next.attach) next.attach();
    else if(wf==="repair"&&!inspectOnly&&next.experimentId&&!next.admitting&&!next.busy&&!next.blocked)
      void sliceHandlers.repair.inspect(ctx,next.experimentId);
    renderAll();
  }

  function renderNav() {
    var selected = state.repair.inspectOnly ? "approval" : state.workflow;
    var navBtns = document.querySelectorAll("[data-conv-wf]");
    for (var i = 0; i < navBtns.length; i++) {
      var target = navBtns[i].getAttribute("data-conv-wf");
      navBtns[i].setAttribute("aria-label",navBtns[i].textContent);
      navBtns[i].classList.toggle("chosen", target === selected);
      navBtns[i].setAttribute("aria-pressed", target === selected ? "true" : "false");
    }
  }

  function renderAll() {
    stopStepClock();
    renderNav();
    syncRagShell();
    var thread = byId("conv-thread");
    if (!thread) return;
    if (tasks) {
      taskForm.classList.toggle("hidden", !isTask(state.workflow));
      approvalForm.classList.toggle("hidden", state.workflow !== "approval");
      byId("conv-composer-form").classList.toggle("hidden", isTask(state.workflow) || state.workflow === "approval" || Boolean(state.repair.inspectOnly));
    }
    var focused = document.activeElement;
    var disclosure = focused && focused.closest?.("details.conv-activity");
    var focusId = disclosure && disclosure.getAttribute("data-activity");
    if (focusId && state.activities[focusId]) state.activities[focusId].expanded = disclosure.open;
    if (!isTask(state.workflow)) clearEl(thread);
    if (state.error) {
      var errCard = h("div", "conv-card error");
      errCard.setAttribute("role", "alert");
      errCard.appendChild(h("strong", null, "Thông báo"));
      errCard.appendChild(h("p", null, formatSafeError(state.error)));
      thread.appendChild(errCard);
    }
    var handler = sliceHandlers[state.workflow];
    if (handler && handler.render) {
      handler.render(thread, ctx);
    } else if (state.workflow === "approval") {
      var infoCard = h("div", "conv-card");
      infoCard.appendChild(h("strong", null, APPROVAL_INFO_TITLE_VI));
      infoCard.appendChild(h("p", "muted", APPROVAL_INFO_DESC_VI));
      thread.appendChild(infoCard);
    }
    var appMode = state.repair.approval && state.repair.approval.control && state.repair.approval.control.mode;
    if (state.repair.experiment && state.repair.experiment.status === "waiting-approval" && (!appMode || appMode === "waiting")) {
      var waitBadge = byId("conv-status-badge");
      if (waitBadge) waitBadge.textContent = displayStatus("waiting-approval");
      if (state.workflow === "repair") {
        var waitNote = h("div", "conv-card");
        waitNote.setAttribute("role", "status");
        waitNote.appendChild(h("p", "muted", APPROVAL_WAITING_NOTE_VI));
        thread.appendChild(waitNote);
      }
    }
    syncDefaultSubmitButton();
    renderTargets();
    renderAuto(thread);
    if (focused?.isConnected && focused.closest?.('.repair-step')) focused.focus({preventScroll:true});
    if (focusId) {
      for (var item of thread.querySelectorAll("details.conv-activity")) {
        if (item.getAttribute("data-activity") === focusId) item.querySelector("summary").focus({preventScroll:true});
      }
    }
    renderInspectorSummary();
  }

${CONVERSATION_TRIAGE_SCRIPT}
  sliceHandlers.triage.configureRepository(document.body && document.body.getAttribute("data-repository"));
${CONVERSATION_QUESTIONS_SCRIPT}
  async function confirmPresentation(ctx, id, displayed) {
    var snapshot = await ctx.apiCall("repairStateRefresh", {id:id});
    var exp = snapshot.experiment || snapshot;
    if (ctx.state.workflow !== "repair" || ctx.state.repair.approval !== displayed) {
      throw new Error("Approval changed. Reload and inspect the current action.");
    }
    var current = await ctx.apiCall("repairApprovalRead", {id:id});
    if (ctx.state.workflow !== "repair" || ctx.state.repair.experimentId !== id ||
        ctx.state.repair.approval !== displayed || ctx.state.streamBroken ||
        exp.id !== id || exp.status !== "waiting-approval" || approvalVersion(exp) !== displayed.control.version ||
        current.control.version !== displayed.control.version || current.control.mode !== "waiting" ||
        JSON.stringify(current.presentation) !== JSON.stringify(displayed.presentation) ||
        JSON.stringify(current.inspection) !== JSON.stringify(displayed.inspection)) {
      throw new Error("Approval changed. Reload and inspect the current action.");
    }
  }
  function approvalVersion(exp){return exp.control === null ? exp.approvalControlVersion : exp.control?.controlVersion;}
  function consentErr(st,app,exp){
    var DIG_RE=/^sha256:[a-f0-9]{64}$/,hasT=function(v){return typeof v==="string"&&v.trim().length>0;};
    if(st.streamBroken||st.repair.decisionSubmitting)return"Stream broken or pending";
    if(exp&&exp.status!=="waiting-approval")return"No pending approval";
    if(!app||typeof app!=="object")return"No approval loaded";
    var c=app.control,p=app.presentation,ins=app.inspection;
    if(!c||c.mode!=="waiting"||!Number.isSafeInteger(c.version)||c.version<0)return"Control not waiting";
    if(!exp||approvalVersion(exp)!==c.version)return"Control versions disagree. Reload owner state.";
    if(!p||typeof p.presentationDigest!=="string"||!DIG_RE.test(p.presentationDigest))return"Invalid digest";
    if(!Number.isSafeInteger(p.requestVersion)||p.requestVersion<1)return"Invalid request version";
    var cnt=p.page&&p.page.pageCount,el=p.elements;
    if(!Number.isSafeInteger(cnt)||cnt<1||(p.page&&p.page.truncated))return"Invalid page count";
    var tOk=el&&((Array.isArray(el.targets)&&el.targets.length&&el.targets.every(hasT))||hasT(el.targets));
    if(!el||!hasT(el.action)||!hasT(el.necessity)||!tOk||!hasT(el.consequences)||!hasT(el.verificationStatus))return"Missing summary elements";
    if(!ins||ins.presentationDigest!==p.presentationDigest||!Array.isArray(ins.pages)||ins.pages.length!==cnt||!ins.pages.every(hasT))return"Inspection missing or mismatched";
    return"";
  }
${CONVERSATION_REPAIR_SCRIPT}

  function bindUi() {
    bindRagKeys();
    var navBtns = document.querySelectorAll("[data-conv-wf]");
    for (var i = 0; i < navBtns.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var wf = btn.getAttribute("data-conv-wf");
          if (wf) switchWorkflow(wf);
        });
      })(navBtns[i]);
    }
    if (approvalForm) approvalForm.onsubmit = function(event) {
      event.preventDefault();
      if (state.workflow !== "approval") return;
      var id = byId("experiment").value.trim(), r = state.repair;
      if (!memToken || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
        state.error = APPROVAL_INVALID_VI;
        setStatus("Error");
        renderAll();
        return;
      }
      if (r.busy || r.admitting || r.blocked || r.intake) {
        state.error = APPROVAL_BUSY_VI;
        setStatus("Error");
        renderAll();
        return;
      }
      switchWorkflow("repair", true);
      sliceHandlers.repair.inspect(ctx, id);
    };
    var tokenBtn = byId("conv-btn-token");
    var tokenInput = byId("conv-token-input");
    var theme = byId("conv-theme");
    if (theme) {
      var themeKey = "slop_workspace_theme";
      function applyTheme(value) {
        var choice = ["paper", "slate", "obsidian"].includes(value) ? value : "paper";
        document.body.setAttribute("data-studio-theme", choice);
        theme.value = choice;
      }
      try { applyTheme(localStorage.getItem(themeKey)); } catch { applyTheme("paper"); }
      theme.addEventListener("change", function () {
        applyTheme(theme.value);
        try { localStorage.setItem(themeKey, theme.value); } catch { /* Storage can be unavailable. */ }
      });
    }
    if (tokenBtn && tokenInput) {
      tokenBtn.addEventListener("click", function () {
        var token = (tokenInput.value || "").trim();
        tokenInput.value = "";
        if (token === memToken) return;
        var replacing=Boolean(memToken);
        if (replacing) {
          sliceHandlers.repair.cancelDescription(ctx);
          cancelAuto();
          detachStream();
          var workflow = state.repair.inspectOnly ? "approval" : state.workflow;
          // Retired callbacks retain their own inactive context, including pending admissions.
          state.workflow = null;
          state = initialState(workflow);
          ctx = makeContext();
          clearEl(byId("conv-slice-fields"));
          ["conv-prompt-input", "experiment", "task", "version"].forEach(function(id) {
            var field = byId(id);
            if (field) field.value = "";
          });
          if (tasks && isTask(workflow)) tasks.select(workflow);
        }
        memToken = token;
        if(auto){auto.checked=false;state.questions.autoKey=sessionStorage.getItem("studio.auto");}
        void loadTargets();
        state.error = null;
        state.repair.catalogLoaded = false;
        if (!replacing && memToken && state.workflow === "repair") sliceHandlers.repair.initFromQuery(ctx);
        setStatus(memToken ? "Token Set" : "No Token");
        renderAll();
      });
    }
    if(memToken)void loadTargets();
    var form = byId("conv-composer-form");
    if (form) {
      form.addEventListener("submit", function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        if (state.repair.inspectOnly) return;
        if (!memToken) {
          state.error = TOKEN_REQUIRED_VI;
          renderAll();
          return;
        }
        if(picker&&byId("conv-submit-btn").disabled)return;
        if(auto && state.workflow==="questions" && !state.questions.sessionId && auto.checked)return void submitAuto();
        if(state.workflow==="repair"&&!state.repair.intake)state.repair.autoTarget=null;
        var handler = sliceHandlers[state.workflow];
        if (handler && handler.submit) void handler.submit(ctx);
      });
    }
    if (memToken && state.workflow === "repair") {
      sliceHandlers.repair.initFromQuery(ctx);
    }
    setStatus(state.statusLabel);
    renderAll();
  }

  function makeContext() {
    return { state, h, clearEl, apiCall, connectActivityStream, renderActivityDetails, renderAll, setStatus, byId };
  }
  var ctx = makeContext();
  bindUi();
})();`;

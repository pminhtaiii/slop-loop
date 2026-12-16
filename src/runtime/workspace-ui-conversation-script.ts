/**
 * Studio stream and workflow state.
 * Keeps credentials in memory only, detaches readers cleanly on switch, and forbids status polling.
 */

import { CONVERSATION_TRIAGE_SCRIPT } from './workspace-ui-conversation-triage.ts';
import { CONVERSATION_QUESTIONS_SCRIPT } from './workspace-ui-conversation-questions.ts';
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

  var state = {
    workflow: (typeof document !== "undefined" && document.body && document.body.getAttribute("data-initial-wf")) || "questions",
    statusLabel: "Ready",
    error: null,
    streamBroken: false,
    pendingSubmit: false,
    activities: {},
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
    state.statusLabel = label;
    var badge = byId("conv-status-badge");
    if (badge) badge.textContent = label;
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
      throw err;
    }
    return parsed && Object.prototype.hasOwnProperty.call(parsed, "result") ? parsed.result : parsed;
  }

  function detachStream() {
    streamGeneration += 1;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (silenceTimer) {
      clearTimeout(silenceTimer);
      silenceTimer = null;
    }
    if (activeAbort) {
      try { activeAbort.abort(); } catch (_) {}
      activeAbort = null;
    }
  }

  function validateEventPayload(rawObj, expectedActivityId) {
    if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) return null;
    if (rawObj.activityId !== expectedActivityId) return null;
    if (typeof rawObj.sequence !== "number" || !Number.isInteger(rawObj.sequence) || rawObj.sequence < 1) return null;
    if (rawObj.workflow !== state.workflow || typeof rawObj.stage !== "string" || typeof rawObj.summary !== "string") return null;
    if (!Object.hasOwn(VALID_KINDS, rawObj.kind)) return null;
    return rawObj;
  }

  function appendActivityEvent(activityId, ev) {
    var rec = state.activities[activityId];
    if (!rec) {
      rec = { events: [], lastSeq: 0, terminal: false, broken: false, unavailable: false };
      state.activities[activityId] = rec;
    }
    if (ev.sequence <= rec.lastSeq) return "duplicate";
    if (ev.sequence !== rec.lastSeq + 1) return "gap";
    rec.events.push(ev);
    rec.lastSeq = ev.sequence;
    if (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "waiting") {
      rec.terminal = true;
    }
    return "ok";
  }

  function connectActivityStream(activityId, handlers) {
    detachStream();
    var myGen = streamGeneration;
    if (!state.activities[activityId]) {
      state.activities[activityId] = { events: [], lastSeq: 0, terminal: false, broken: false, unavailable: false };
    }
    state.streamBroken = false;
    var retries = 0;

    function clearSilence() {
      if (silenceTimer) {
        clearTimeout(silenceTimer);
        silenceTimer = null;
      }
    }

    function armSilence(ctrl) {
      clearSilence();
      silenceTimer = setTimeout(function () {
        if (myGen !== streamGeneration) return;
        try { ctrl.abort(); } catch (_) {}
        scheduleReconnect();
      }, SILENCE_TIMEOUT_MS);
    }

    function failStream(msg, unavailable) {
      if (myGen !== streamGeneration) return;
      clearSilence();
      state.streamBroken = true;
      state.pendingSubmit = false;
      state.error = msg;
      if (state.activities[activityId] && unavailable) state.activities[activityId].unavailable = true;
      setStatus("Stream Interrupted");
      if (handlers && handlers.onFailure) handlers.onFailure(msg);
      renderAll();
    }

    function scheduleReconnect() {
      if (myGen !== streamGeneration || retryTimer) return;
      clearSilence();
      var rec = state.activities[activityId];
      if (rec && rec.terminal) return;
      if (retries >= RETRY_DELAYS_MS.length) {
        failStream("Activity history connection lost after bounded retries. Refresh state before acting.", true);
        return;
      }
      var delay = RETRY_DELAYS_MS[retries++];
      setStatus("Reconnecting...");
      renderAll();
      retryTimer = setTimeout(function () {
        retryTimer = null;
        if (myGen === streamGeneration) void runAttempt();
      }, delay);
    }

    async function runAttempt() {
      if (myGen !== streamGeneration) return;
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : { abort: function () {}, signal: undefined };
      activeAbort = ctrl;
      var rec = state.activities[activityId];
      var hdrs = {};
      if (memToken) hdrs["x-operator-token"] = memToken;
      if (rec && rec.lastSeq > 0) hdrs["Last-Event-ID"] = String(rec.lastSeq);
      try {
        var streamRoute = routeUrl("activityStream", { id: activityId });
        armSilence(ctrl);
        var res = await fetch(streamRoute.path, { method: "GET", headers: hdrs, signal: ctrl.signal });
        if (myGen !== streamGeneration) { return; }
        if (!res.ok) {
          clearSilence();
          if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410 || res.status === 400) {
            failStream("Activity unavailable (" + res.status + "). Use an authorized refresh where supported.", res.status === 404 || res.status === 410);
            return;
          }
          scheduleReconnect();
          return;
        }
        if (!res.body || typeof res.body.getReader !== "function") {
          failStream("Browser streaming unsupported.", true);
          return;
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder("utf-8");
        var buffer = "";
        var curId = null;
        var curData = [];

        function flushBlock() {
          if (!curData.length) { curId = null; return "ok"; }
          var rawText = curData.join("\n");
          var frameId = curId;
          curId = null;
          curData = [];
          var obj = null;
          try { obj = JSON.parse(rawText); } catch (_) { return "malformed"; }
          var valid = validateEventPayload(obj, activityId);
          if (!valid || String(valid.sequence) !== frameId) return "malformed";
          var status = appendActivityEvent(activityId, valid);
          if (status === "gap") return "gap";
          if (status === "ok") {
            if (handlers && handlers.onEvent) handlers.onEvent(valid);
            renderAll();
          }
          return "ok";
        }

        for (;;) {
          var next = await reader.read();
          if (myGen !== streamGeneration) { try { await reader.cancel(); } catch (_) {} return; }
          if (next.done) {
            buffer += decoder.decode();
            break;
          }
          armSilence(ctrl);
          buffer += decoder.decode(next.value, { stream: true });
          var lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || "";
          for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (line === "") {
              var outcome = flushBlock();
              if (outcome === "malformed") {
                try { await reader.cancel(); } catch (_) {}
                failStream("Malformed activity event received; pending actions disabled.", false);
                return;
              }
              if (state.activities[activityId].terminal) {
                clearSilence();
                void reader.cancel().catch(function(){});
                if (handlers && handlers.onTerminal) handlers.onTerminal(state.activities[activityId]);
                renderAll();
                return;
              }
              if (outcome === "gap") {
                try { await reader.cancel(); } catch (_) {}
                scheduleReconnect();
                return;
              }
            } else if (line.charAt(0) === ":") {
              // Comment heartbeat refreshes silence timer only.
            } else if (line.indexOf("id:") === 0) {
              curId = line.slice(3).trim();
            } else if (line.indexOf("data:") === 0) {
              curData.push(line.slice(5).trimStart());
            } else if (line.indexOf("event:") !== 0 && line.indexOf("retry:") !== 0) {
              try { await reader.cancel(); } catch (_) {}
              failStream("Malformed SSE frame line; pending actions disabled.", false);
              return;
            }
          }
        }
        clearSilence();
        if (buffer.trim() !== "") {
          failStream("Truncated SSE frame received; pending actions disabled.", false);
          return;
        }
        // EOF without terminal frame is an interruption, never inferred success.
        scheduleReconnect();
      } catch (err) {
        if (myGen !== streamGeneration) return;
        clearSilence();
        scheduleReconnect();
      }
    }

    void runAttempt();
  }

  function renderActivityDetails(container, activityId, openByDefault) {
    var rec = activityId ? state.activities[activityId] : null;
    if (!rec || !rec.events.length) return;
    var details = document.createElement("details");
    details.className = "conv-activity";
    if (openByDefault || !rec.terminal) details.setAttribute("open", "");
    var sum = h("summary", null, rec.terminal ? (rec.events.length + " steps · " + rec.events[rec.events.length - 1].kind) : "Working… (" + rec.events.length + " steps)");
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

  function switchWorkflow(wf) {
    if (wf === state.workflow) return;
    detachStream();
    var prev = state[state.workflow], next = state[wf] || {};
    var prompt = byId("conv-prompt-input");
    if(state.workflow==="triage"){
      clearEl(byId("conv-slice-fields"));
      byId("conv-submit-btn").textContent="Send";
    }else{
      prev.draft = prompt && prompt.value;
      prev.blocked = state.streamBroken || state.pendingSubmit || Boolean(prev.busy);
      ++prev.generation;
    }
    if(prompt){
      prompt.oninput = null;
      prompt.required = prompt.disabled = false;
      prompt.value = next.draft || "";
      prompt.setAttribute("aria-label","Conversation request");
    }
    prev.error = state.error;
    prev.statusLabel = state.statusLabel;
    state.workflow = wf;
    setStatus(next.statusLabel || "Ready");
    state.repair.approval = null;
    state.questions.pendingActivityId = null;
    state.repair.decisionSubmitting = false;
    state.repair.answerSubmitting = false;
    state.error = next.error || null;
    state.streamBroken = Boolean(next.blocked);
    state.pendingSubmit = Boolean(next.admitting);
    if (next.attach) next.attach();
    renderAll();
  }

  function renderNav() {
    var navBtns = document.querySelectorAll("[data-conv-wf]");
    for (var i = 0; i < navBtns.length; i++) {
      var target = navBtns[i].getAttribute("data-conv-wf");
      navBtns[i].classList.toggle("chosen", target === state.workflow);
      navBtns[i].setAttribute("aria-pressed", target === state.workflow ? "true" : "false");
    }
  }

  function renderAll() {
    renderNav();
    var thread = byId("conv-thread");
    if (!thread) return;
    clearEl(thread);
    if (state.error) {
      var errCard = h("div", "conv-card error");
      errCard.setAttribute("role", "alert");
      errCard.appendChild(h("strong", null, "Notice"));
      errCard.appendChild(h("p", null, state.error));
      thread.appendChild(errCard);
    }
    var handler = sliceHandlers[state.workflow];
    if (handler && handler.render) {
      handler.render(thread, ctx);
    } else {
      var infoCard = h("div", "conv-card");
      infoCard.appendChild(h("strong", null, "Workflow not yet released in this slice"));
      infoCard.appendChild(h("p", "muted", "Choose Ask codebase or Fix bug & Approval in the sidebar."));
      thread.appendChild(infoCard);
    }
    var inspectorSummary = byId("conv-inspector-body");
    if (inspectorSummary) {
      clearEl(inspectorSummary);
      inspectorSummary.appendChild(h("div", "muted", "Controlled / host capability diagnostics (never hides approvals): Workflow=" + state.workflow + " · Status=" + state.statusLabel));
    }
  }

${CONVERSATION_TRIAGE_SCRIPT}
  sliceHandlers.triage.configureRepository(document.body && document.body.getAttribute("data-repository"));
${CONVERSATION_QUESTIONS_SCRIPT}
  async function confirmPresentation(ctx, id, displayed) {
    var snapshot = await ctx.apiCall("repairStateRefresh", {id:id});
    var exp = snapshot.experiment || snapshot;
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
    var navBtns = document.querySelectorAll("[data-conv-wf]");
    for (var i = 0; i < navBtns.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var wf = btn.getAttribute("data-conv-wf");
          if (wf) switchWorkflow(wf);
        });
      })(navBtns[i]);
    }
    var tokenBtn = byId("conv-btn-token");
    var tokenInput = byId("conv-token-input");
    if (tokenBtn && tokenInput) {
      tokenBtn.addEventListener("click", function () {
        memToken = (tokenInput.value || "").trim();
        tokenInput.value = "";
        state.error = null;
        state.repair.catalogLoaded = false;
        if (memToken && state.workflow === "repair") sliceHandlers.repair.initFromQuery(ctx);
        setStatus(memToken ? "Token Set" : "No Token");
        renderAll();
      });
    }
    var form = byId("conv-composer-form");
    if (form) {
      form.addEventListener("submit", function (ev) {
        if (ev && ev.preventDefault) ev.preventDefault();
        var handler = sliceHandlers[state.workflow];
        if (handler && handler.submit) void handler.submit(ctx);
      });
    }
    if (memToken && state.workflow === "repair") {
      sliceHandlers.repair.initFromQuery(ctx);
    }
    renderAll();
  }

  var ctx = { state, h, clearEl, apiCall, connectActivityStream, renderActivityDetails, renderAll, setStatus, byId };
  bindUi();
})();`;

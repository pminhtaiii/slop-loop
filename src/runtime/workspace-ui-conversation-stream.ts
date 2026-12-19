// Shared browser activity reader and reconnect lifecycle.
export const CONVERSATION_STREAM = String.raw`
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
    if (state.workflow === "repair" && ev.stage === "tool" && !recordTool(rec,ev)) {
      rec.lastSeq = ev.sequence;
      return "duplicate";
    }
    if (state.workflow === "repair" && ev.details?.experimentId) {
      rec.experimentId ??= ev.details.experimentId;
      // Invocation numbers restart on resume. Replayed sequences were rejected above.
      if (ev.kind === "progress" && ev.stage === "resumed" && ev.details.experimentId === rec.experimentId) {
        rec.resumeSequence = ev.sequence;
      }
    }
    rec.events.push(ev);
    rec.observedAt = Date.now();
    rec.reconnecting = false;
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
      var rec = state.activities[activityId];
      if (rec) { rec.interrupted = true; rec.reconnecting = false; }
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
      if (rec) rec.reconnecting = true;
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
`;

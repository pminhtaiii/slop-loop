import { CONVERSATION_PREVIEW } from './workspace-ui-conversation-preview.ts';
import { ACTIVITY_MAX_EVENTS_PER_OP } from './workspace-ui-activity.ts';

// Shared browser activity reader and reconnect lifecycle.
export const CONVERSATION_STREAM = String.raw`
  ${CONVERSATION_PREVIEW}
  function detachStream() {
    Object.values(state.activities).forEach(clearDraft);
    byId("specialist-announcements")?.remove();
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
    if (rec.terminal || ev.sequence <= rec.lastSeq) return "duplicate";
    if (ev.sequence !== rec.lastSeq + 1) return "gap";
    if (state.workflow === "repair") {
      var expected = state.repair.experimentId || rec.experimentId;
      if (expected && ev.details?.experimentId && ev.details.experimentId !== expected) return "malformed";
      if (isCommentaryEvent(ev) && ev.details?.eventId) {
        rec.notices ??= new Set();
        if (rec.notices.has(ev.details.eventId)) {
          rec.lastSeq = ev.sequence;
          return "duplicate";
        }
        rec.notices.add(ev.details.eventId);
      }
    }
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
    if(state.workflow==="repair") settleDraft(rec,ev);
    rec.events.push(ev);
    var at = ev.observedAt;
    rec.observedAt = Number.isSafeInteger(at) && at > 0 ? at : rec.replay ? null : Date.now();
    rec.interrupted = false;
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
      clearDraft(rec);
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
        failStream("Mất kết nối lịch sử hoạt động sau các lần thử lại giới hạn. Hãy làm mới trạng thái trước khi thao tác tiếp.", true);
        return;
      }
      var delay = RETRY_DELAYS_MS[retries++];
      clearDraft(rec);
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
      if (state.workflow === "repair" && (rec.lastSeq || state.repair.experiment)) rec.replay = true;
      var hdrs = {};
      var nonce = null;
      if (state.workflow === "repair" && typeof globalThis.crypto?.randomUUID === "function") {
        nonce = globalThis.crypto.randomUUID();
        hdrs["x-studio-preview"] = nonce;
      }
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
            var accessMsg = res.status === 401 || res.status === 403
              ? "Thiếu quyền truy cập luồng hoạt động (" + res.status + "). Vui lòng kiểm tra mã truy cập trước khi làm mới."
              : "Lịch sử hoạt động không khả dụng hoặc đã hết hạn (" + res.status + "). Hãy làm mới trạng thái từ hệ thống.";
            failStream(accessMsg, res.status === 404 || res.status === 410);
            return;
          }
          scheduleReconnect();
          return;
        }
        if (!res.body || typeof res.body.getReader !== "function") {
          failStream("Trình duyệt không hỗ trợ đọc luồng cập nhật trực tiếp.", true);
          return;
        }
        var replayThrough = res.headers?.get?.("X-Studio-Replay-Through");
        if (rec.reconnecting && state.workflow === "repair") {
          rec.reconnecting = false;
          renderAll();
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder("utf-8");
        var buffer = "";
        var curId = null;
        var curData = [],ephemeralType=null, boundRun=null;

        function flushBlock() {
          var ephemeral=ephemeralType;
          ephemeralType=null;
          if (!curData.length) { curId = null; return "ok"; }
          var rawText = curData.join("\n");
          var frameId = curId;
          curId = null;
          curData = [];
          var obj = null;
          try { obj = JSON.parse(rawText); } catch (_) { return "malformed"; }
          if (ephemeral) {
            if(!nonce || frameId!==null || !obj) return "ok";
            if(ephemeral==="repair-run") {
              if(!boundRun && obj.activityId===activityId && obj.nonce===nonce && obj.cursor===rec.lastSeq &&
                 obj.experimentId===rec.experimentId && typeof obj.runId==="string" && obj.runId &&
                 (!rec.previewRun || rec.previewRun===obj.runId)) boundRun=obj.runId;
            } else if(boundRun && obj.runId===boundRun) receivePreview(rec,obj,activityId,nonce);
            return "ok";
          }
          var valid = validateEventPayload(obj, activityId);
          if (!valid || String(valid.sequence) !== frameId) return "malformed";
          if (state.workflow === "repair" && valid.sequence > rec.lastSeq + 1) {
            // A reconnect batch may interleave earlier frames. Never advance the
            // cursor over holes, including a terminal frame delivered early.
            if (valid.sequence > ${ACTIVITY_MAX_EVENTS_PER_OP}) return "gap";
            rec.pending ??= new Map();
            if (!rec.pending.has(valid.sequence)) rec.pending.set(valid.sequence, valid);
            if (!rec.partial) { rec.partial = true; renderAll(); }
            return "ok";
          }
          var changed = false;
          do {
            if (rec.replay && replayThrough != null && valid.sequence > Number(replayThrough)) rec.replay = false;
            var status = appendActivityEvent(activityId, valid);
            if (status === "gap" || status === "malformed") return status;
            if (status === "ok") {
              changed = true;
              if (handlers && handlers.onEvent) handlers.onEvent(valid);
            }
            valid = rec.pending?.get(rec.lastSeq + 1);
            if (valid) rec.pending.delete(valid.sequence);
          } while (valid && !rec.terminal);
          var partial = !!rec.pending?.size;
          if (changed || Boolean(rec.partial) !== partial) {
            rec.partial = partial;
            renderAll();
          }
          return "ok";
        }

        for (;;) {
          var next = await reader.read();
          if (myGen !== streamGeneration || ctrl !== activeAbort || ctrl.signal?.aborted) { try { await reader.cancel(); } catch (_) {} return; }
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
                failStream("Sự kiện hoạt động không hợp lệ; các thao tác đang chờ đã bị khóa cho tới khi làm mới.", false);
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
              // A heartbeat after a gap ends the replay batch. Ask again from
              // the contiguous cursor without ever accepting a displaced result.
              if (rec.partial) {
                void reader.cancel().catch(function(){});
                scheduleReconnect();
                return;
              }
            } else if (line==="event: preview" || line==="event: repair-run") {ephemeralType=line.slice(7);
            } else if (line.indexOf("id:") === 0) {
              curId = line.slice(3).trim();
            } else if (line.indexOf("data:") === 0) {
              curData.push(line.slice(5).trimStart());
            } else if (line.indexOf("event:") !== 0 && line.indexOf("retry:") !== 0) {
              try { await reader.cancel(); } catch (_) {}
              failStream("Dữ liệu luồng SSE không hợp lệ; các thao tác đang chờ đã bị khóa.", false);
              return;
            }
          }
        }
        clearSilence();
        if (buffer.trim() !== "") {
          failStream("Khung dữ liệu SSE bị cắt cụt; các thao tác đang chờ đã bị khóa.", false);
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

import { CONVERSATION_COMMENTARY } from './workspace-ui-conversation-commentary.ts';
import { toolLabels } from './repair-tools.ts';
/** Browser-side display of admitted repair activity. Preserve host timing across replay. */
export const CONVERSATION_STEPS = String.raw`
${CONVERSATION_COMMENTARY}
  var toolLabels = ${JSON.stringify(toolLabels)};
  var toolLabelsVi = {
    "read-file": "Đọc tệp",
    "list-dir": "Liệt kê thư mục",
    "search-code": "Tìm mã nguồn",
    "run-command": "Chạy lệnh",
    "run-check": "Chạy kiểm tra",
    "inspect-diff": "Xem khác biệt",
    "apply-patch": "Áp dụng bản vá"
  };
  function toolLabelVi(op) {
    return Object.hasOwn(toolLabelsVi, op) ? toolLabelsVi[op] : "Thao tác công cụ";
  }
  function roleLabelVi(role) {
    var key = String(role).toLowerCase();
    return Object.hasOwn(ALLOWED_SPEAKER_ROLES, key) ? ALLOWED_SPEAKER_ROLES[key] : ALLOWED_SPEAKER_ROLES.runtime;
  }
  function ownerStatusLabelVi(status) {
    var map = {
      "waiting-approval": "Đang chờ phê duyệt",
      "waiting-info": "Đang chờ bổ sung thông tin",
      "completed": "Đã hoàn tất",
      "failed": "Thất bại",
      "running": "Đang xử lý",
      "rejected": "Đã từ chối"
    };
    return typeof status === "string" && Object.hasOwn(map, status) ? map[status] : "Chưa xác định";
  }
  function recordTool(rec, event) {
    var d = event.details;
    if (!d || !["runtime","coder"].includes(d.role) || !Object.hasOwn(toolLabels,d.operation) || !Number.isSafeInteger(d.invocation) || d.invocation < 1 ||
        !["start","end","error","cancelled","unknown"].includes(d.phase) || !d.experimentId ||
        (state.repair.experimentId && state.repair.experimentId !== d.experimentId)) return false;
    if (!rec.tools) rec.tools = new Map();
    var segment = rec.resumeSequence || 0;
    var key = segment + ":" + d.invocation;
    var call = rec.tools.get(key);
    if (call && (call.phase !== "start" || d.phase === "start" || d.operation !== call.operation || d.role !== call.role.toLowerCase())) return false;
    rec.tools.set(key,{segment:segment,experiment:d.experimentId, operation:d.operation,phase:d.phase,role:d.role==="coder"?"Coder":"Runtime",
      since: d.phase==="start" && Number.isSafeInteger(d.at) && d.at>0 ? d.at : null});
    return true;
  }

  function renderTools(group,rec,id,timing,toggle) {
    var repair = state.repair;
    if (repair.activityIds?.at(-1)!==id) return false;
    var calls=[],partial=false;
    repair.activityIds.forEach(function(aid){
      var history=state.activities[aid];
      if(!history || history.experimentId!==repair.experimentId)return;
      var truncated=history.events.some(function(event){return event.stage==="tool_partial";});
      if(truncated)partial=true;
      history.tools?.forEach(function(call){
        if(call.experiment===repair.experimentId) calls.push({call:call,live:!truncated && timing && aid===id && call.segment===(rec.resumeSequence || 0) && call.phase==="start"});
      });
    });
    if(!calls.length && !partial)return false;
    calls.reverse();
    var running=calls.filter(function(entry){return entry.live;});
    var current=running[0]?.call;
    if(!repair.toolRow || repair.toolRowExperiment!==repair.experimentId) {
      repair.toolRowExperiment=repair.experimentId;
      var row=h("details","repair-step tool-history");
      row.appendChild(h("summary"));
      var list=h("ol");
      list.style.maxHeight="12rem";
      list.style.overflowY="auto";
      list.style.paddingLeft="1.5rem";
      row.appendChild(list);
      repair.toolRow=row;
    }
    var details=repair.toolRow, items=details.lastElementChild;
    var scroll=items.scrollTop;
    clearEl(items);
    calls.forEach(function(entry){
      var op=entry.call.operation;
      var role=roleLabelVi(entry.call.role);
      var status=entry.live?"đang chạy":entry.call.phase==="start"?"ghi nhận đang chạy lần cuối":entry.call.phase==="end"?"hoàn tất":entry.call.phase==="error"?"lỗi":entry.call.phase==="cancelled"?"đã hủy":"chưa rõ kết quả";
      items.appendChild(h("li",null,role+" · "+toolLabelVi(op)+" · "+status));
    });
    group.appendChild(details);
    items.scrollTop=scroll;
    function tick(){
      var label="Lịch sử công cụ";
      if(current){
        label=toolLabelVi(current.operation);
        if(running.length>1)label+=" + "+(running.length-1)+" thao tác khác đang chạy";
        if(current.since!==null)label+=" · "+Math.max(0,Math.floor((Date.now()-current.since)/1000))+" giây";
      }else if(timing)label=waitText(rec.observedAt,Date.now());
      details.firstElementChild.textContent=label+" · "+calls.length+(calls.length===1?" call":" calls")+(partial?" · Partial history":"");
      if(timing)setActivityTitle(toggle,details.firstElementChild.textContent);
      if(timing)stepTimer=setTimeout(tick,1000);
    }
    tick();
    return true;
  }

  function waitText(since, now) {
    if (since == null) return "Đang chờ cập nhật";
    return "Đang chờ cập nhật · " + Math.max(0, Math.floor((now-since)/1000)) + " giây kể từ cập nhật gần nhất";
  }

  var stepTimer;
  function stopStepClock() {
    if (stepTimer !== undefined) clearTimeout(stepTimer);
    stepTimer = undefined;
  }
  globalThis.addEventListener?.("pagehide", stopStepClock);

  function stepLabel(event) {
    var labels = {
      experiment_started:"Đã tiếp nhận thử nghiệm",workspace_setup:"Đang chuẩn bị môi trường Docker",workspace_ready:"Môi trường Docker đã sẵn sàng",workspace_failed:"Chuẩn bị môi trường Docker",resumed:"Đã tiếp tục sửa lỗi",
      admitted:"Đã tiếp nhận yêu cầu", investigating:"Đã bắt đầu điều tra", investigate:"Điều tra mã nguồn",
      failing_check:"Kiểm tra ban đầu", proposed_plan:"Đã đề xuất kế hoạch", approval_pending:"Đang chờ phê duyệt",
      approval_recorded:"Đã ghi nhận phê duyệt", clarification_pending:"Cần bổ sung thông tin",
      answers_recorded:"Đã ghi nhận câu trả lời", direction_recorded:"Đã ghi nhận chỉ đạo", rejected:"Đã từ chối",
      patch_applied:"Áp dụng bản vá", diff_available:"Đã có khác biệt mã nguồn", verify:"Kiểm tra xác minh", review:"Đánh giá mã nguồn",
      replan:"Điều chỉnh kế hoạch", deliver:"Bàn giao kết quả", ended:"Đã dừng", running:"Ghi nhận đang chạy lần cuối",
      status_unknown:"Chưa rõ trạng thái"
    };
    var check=/^(baseline|verification)_([1-9][0-9]{0,2})_(preparing|validating|pass|fail|timeout|error|not-run)$/.exec(event.stage);
    if(check)return (check[1]==="baseline"?"Kiểm tra ban đầu":"Kiểm tra xác minh")+" "+check[2]+" · "+({preparing:"đang chuẩn bị",validating:"chờ xác nhận",pass:"đạt",fail:"không đạt",timeout:"quá thời gian",error:"lỗi","not-run":"chưa chạy"})[check[3]];
    var name = Object.hasOwn(labels,event.stage) ? labels[event.stage] : "Cập nhật sửa lỗi";
    if (event.kind === "failed" || event.details?.outcome === "failure") return name+" · thất bại";
    if (event.details?.outcome === "success") return name+" · thành công";
    return name;
  }

  var activityKinds = {
    "read-file":"lượt đọc tệp", "search-code":"lượt tìm mã nguồn", "run-check":"lượt kiểm tra",
    "list-dir":"lượt liệt kê thư mục", "run-command":"lượt chạy lệnh",
    "inspect-diff":"lượt xem khác biệt", "apply-patch":"lượt áp dụng bản vá"
  };

  function renderSuccess(group, rec, index, batch, role, operation) {
    if (!batch || batch.role !== role) {
      var row = rec.steps[index];
      if (!row) {
        row = rec.steps[index] = h("details","repair-step tool-success");
        row.appendChild(h("summary"));
        row.appendChild(h("ol"));
      }
      batch = {role:role, counts:new Map(), summary:row.firstElementChild, list:row.lastElementChild};
      clearEl(batch.list);
      group.appendChild(row);
    }
    batch.list.appendChild(h("li",null,toolLabelVi(operation)));
    batch.counts.set(operation,(batch.counts.get(operation) || 0)+1);
    batch.summary.textContent = role+" · "+Array.from(batch.counts,function(entry){
      return entry[1]+" "+activityKinds[entry[0]];
    }).join(", ");
    return batch;
  }

  function setActivityTitle(button,title) {
    button.title = title;
    button.textContent = button.getAttribute?.("aria-expanded")==="true" ? "Hide activity" : title;
  }

  function progressTitle(stage) {
    if (/^(workspace_|experiment_started|admitted)/.test(stage)) return "Preparing the workspace";
    if (/^(baseline_|failing_check)/.test(stage)) return "Checking the reported bug";
    if (/^(verification_|verify)/.test(stage)) return "Checking the fix";
    if (stage === "review") return "Reviewing changes";
    if (stage === "replan") return "Revising the plan";
    if (stage === "investigate" || stage === "investigating") return "Investigating the bug";
    return "Working";
  }

  function renderRepairSteps(container, rec, id) {
    var latest = rec.events.at(-1);
    var active = state.repair.pendingActivityId === id;
    var group = h("section","repair-steps");
    group.setAttribute("aria-label","Lịch sử sửa lỗi");
    var timing = active && !rec.terminal && !rec.interrupted && !rec.reconnecting && !state.streamBroken;
    // Keep the original event order and keyboard focus when the stream redraws.
    if (!rec.toggle) {
      var button = h("button","repair-toggle");
      button.type = "button";
      button.setAttribute("aria-expanded","false");
      button.onclick = function() {
        button.setAttribute("aria-expanded",button.getAttribute("aria-expanded")==="true"?"false":"true");
        setActivityTitle(button,button.title);
      };
      rec.toggle = button;
    }
    var toggle = rec.toggle;
    setActivityTitle(toggle,"Activity details");
    group.appendChild(toggle);
    var hasTools = renderTools(group,rec,id,timing,toggle);
    var truncated = rec.events.some(function(event){return event.stage === "tool_partial";});
    if (rec.partial || rec.unavailable) group.appendChild(h("p","muted","Lịch sử chưa đầy đủ"));
    if (active) {
      var interrupted = rec.interrupted || latest?.stage === "status_unknown";
      var uncertain = state.streamBroken || rec.reconnecting || (interrupted && (!state.repair.experiment || state.repair.experiment.status === "running"));
      var label = h("div","repair-wait");
      if (uncertain) {
        label.textContent = "Trạng thái chưa xác định · " + (rec.reconnecting && !state.streamBroken ? "Đang kết nối lại…" :
          state.repair.experimentId ? "Tải lại trạng thái từ hệ thống" : "Kiểm tra yêu cầu ban đầu trước khi tiếp tục");
      } else if (interrupted) {
        label.textContent = "Trạng thái từ hệ thống · " + ownerStatusLabelVi(state.repair.experiment.status);
      } else if (latest && !rec.terminal && !hasTools) {
        label.className += " repair-routine";
        function tick() {
          var now = Date.now();
          label.textContent = waitText(rec.observedAt,now);
          setActivityTitle(toggle,rec.observedAt == null || now-rec.observedAt >= 15000 ? label.textContent : progressTitle(latest.stage));
          stepTimer = setTimeout(tick,1000);
        }
        tick();
      } else if (latest && rec.terminal) {
        label.textContent = (latest.stage === "running" ? "Cần làm mới" : latest.kind === "waiting" ? "Đang tạm dừng" : "Hoạt động đã kết thúc") + " · " + latest.summary;
      }
      if (label.textContent) group.appendChild(label);
    }
    // Reuse disclosures across stream renders so opening a step never loses its state.
    if (!rec.steps) rec.steps = [];
    var batch, segment = 0;
    rec.events.forEach(function(event,i) {
      if (event.stage === "resumed") segment = event.sequence;
      if (event.stage === "tool_partial") {
        batch = null;
        group.appendChild(h("p","muted","Lịch sử chưa đầy đủ"));
        return;
      }
      if (event.stage==="tool") {
        var d = event.details;
        if (d.experimentId !== state.repair.experimentId) return;
        var role = roleLabelVi(d.role);
        if (d.phase === "start") {
          // Only an immediately paired completion can extend the preceding group.
          var next = rec.events[i+1];
          if (next?.stage !== "tool" || next.details.invocation !== d.invocation) batch = null;
          if (rec.tools.get(segment+":"+d.invocation)?.phase !== "start") return;
          var running = timing && !truncated && segment === (rec.resumeSequence || 0);
          group.appendChild(h("p",running ? "repair-routine" : "bad-text",role+" · "+toolLabels[d.operation]+(running ? " · running" : " · outcome unknown")));
        } else if (d.phase === "end") {
          batch = renderSuccess(group,rec,i,batch,role,d.operation);
        } else {
          batch = null;
          var status = d.phase === "error" ? "lỗi" : d.phase === "cancelled" ? "đã hủy" : "chưa rõ kết quả";
          group.appendChild(h("p","bad-text",role+" · "+toolLabelVi(d.operation)+" · "+status));
        }
        return;
      }
      batch = null;
      if (isCommentaryEvent(event)) {
        renderCommentaryEntry(group, event, state.repair.commentarySeen);
        return;
      }
      if (!rec.steps[i]) {
        var failed = event.kind === "failed" || event.details?.outcome === "failure" || event.stage === "workspace_failed" || /^(baseline|verification)_\d+_(fail|timeout|error|not-run)$/.test(event.stage);
        var row = h("details",failed || event.kind === "waiting" || event.stage === "status_unknown" ? "repair-step" : "repair-step repair-routine");
        row.appendChild(h("summary",failed ? "bad-text" : null,stepLabel(event)));
        row.appendChild(h("p",null,event.summary));
        rec.steps[i] = row;
      }
      group.appendChild(rec.steps[i]);
    });
    if(active && rec.draft)group.appendChild(rec.draft.card);
    container.appendChild(group);
  }
`;

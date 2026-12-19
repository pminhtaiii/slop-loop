import { CONVERSATION_COMMENTARY } from './workspace-ui-conversation-commentary.ts';
/** Browser-side display of admitted repair activity. Timing is local to this view. */
export const CONVERSATION_STEPS = String.raw`
${CONVERSATION_COMMENTARY}
  function waitText(since, now) {
    return "Waiting for an update · " + Math.max(0, Math.floor((now-since)/1000)) + "s since last update";
  }

  var stepTimer;
  function stopStepClock() {
    if (stepTimer !== undefined) clearTimeout(stepTimer);
    stepTimer = undefined;
  }
  globalThis.addEventListener?.("pagehide", stopStepClock);

  function stepLabel(event) {
    var labels = {
      experiment_started:"Experiment admitted",workspace_setup:"Setting up Docker workspace",workspace_ready:"Docker workspace ready",workspace_failed:"Docker workspace setup",resumed:"Repair resumed",
      admitted:"Request accepted", investigating:"Investigation started", investigate:"Investigation",
      failing_check:"Baseline check", proposed_plan:"Plan proposed", approval_pending:"Approval requested",
      approval_recorded:"Approval recorded", clarification_pending:"Clarification requested",
      answers_recorded:"Answers recorded", direction_recorded:"Direction recorded", rejected:"Rejected",
      patch_applied:"Patch", diff_available:"Diff available", verify:"Verification", review:"Review",
      replan:"Plan revision", deliver:"Delivery", ended:"Stopped", running:"Last reported running",
      status_unknown:"Status uncertain"
    };
    var check=/^(baseline|verification)_([1-9][0-9]{0,2})_(preparing|validating|pass|fail|timeout|error|not-run)$/.exec(event.stage);
    if(check)return (check[1]==="baseline"?"Baseline":"Verification")+" check "+check[2]+" · "+({preparing:"preparing",validating:"awaiting validation",pass:"passed",fail:"failed",timeout:"timed out",error:"error","not-run":"not run"})[check[3]];
    var name = Object.hasOwn(labels,event.stage) ? labels[event.stage] : "Repair update";
    if (event.kind === "failed" || event.details?.outcome === "failure") return name+" · failed";
    if (event.details?.outcome === "success") return name+" · succeeded";
    return name;
  }

  function renderRepairSteps(container, rec, id) {
    var latest = rec.events.at(-1);
    var active = state.repair.pendingActivityId === id;
    var group = h("section","repair-steps");
    group.setAttribute("aria-label","Repair history");
    if (active) {
      var interrupted = rec.interrupted || latest?.stage === "status_unknown";
      var uncertain = state.streamBroken || rec.reconnecting || (interrupted && (!state.repair.experiment || state.repair.experiment.status === "running"));
      var label = h("div","repair-wait");
      if (uncertain) {
        label.textContent = "Status uncertain · " + (rec.reconnecting && !state.streamBroken ? "Reconnecting…" :
          state.repair.experimentId ? "Reload owner state" : "Check the original request before continuing");
      } else if (interrupted) {
        label.textContent = "Owner status · " + state.repair.experiment.status;
      } else if (latest && !rec.terminal) {
        function tick() {
          label.textContent = waitText(rec.observedAt,Date.now());
          stepTimer = setTimeout(tick,1000);
        }
        tick();
      } else if (latest) {
        label.textContent = (latest.stage === "running" ? "Refresh required" : latest.kind === "waiting" ? "Paused" : "Activity ended") + " · " + latest.summary;
      }
      if (label.textContent) group.appendChild(label);
    }
    // Reuse disclosures across stream renders so opening a step never loses its state.
    if (!rec.steps) rec.steps = [];
    renderCommentaryFeed(group, rec.events, state.repair && state.repair.commentarySeen);
    rec.events.forEach(function(event,i) {
      if (isCommentaryEvent(event)) return;
      if (!rec.steps[i]) {
        var row = h("details","repair-step");
        var failed = event.kind === "failed" || event.details?.outcome === "failure";
        row.appendChild(h("summary",failed ? "bad-text" : null,stepLabel(event)));
        row.appendChild(h("p",null,event.summary));
        rec.steps[i] = row;
      }
      group.appendChild(rec.steps[i]);
    });
    container.appendChild(group);
  }
`;

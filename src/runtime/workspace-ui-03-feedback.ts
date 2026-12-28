/**
 * English labels and safe error formatting for shared Studio feedback (UI-03).
 * Raw state.statusLabel, event codes, and API payloads remain unchanged for machine checks.
 */
export const CONVERSATION_FEEDBACK_VI = String.raw`
  var STATUS_LABELS_VI = {
    "Ready": "Ready",
    "Token Set": "Token Set",
    "No Token": "No Token",
    "Waiting for an update": "Waiting for an update",
    "Reconnecting...": "Reconnecting...",
    "Stream Interrupted": "Stream Interrupted",
    "Inspecting approval": "Inspecting approval",
    "Waiting for approval": "Waiting for approval",
    "Waiting Approval": "Waiting for approval",
    "waiting-approval": "Waiting for approval",
    "Submitting...": "Sending request…",
    "Sending…": "Sending…",
    "Submitted": "Request admitted",
    "Still running": "Still running",
    "Accounting pending": "Accounting pending",
    "Answered": "Answered",
    "Insufficient Evidence": "Insufficient Evidence",
    "Not Found": "Not Found",
    "Budget Exhausted": "Budget Exhausted",
    "Blocked": "Blocked",
    "Clarification Needed": "Needs information",
    "Needs information": "Needs information",
    "Assessing": "Assessing",
    "Assessed": "Assessed",
    "Session Expired": "Session Expired",
    "Interrupted": "Interrupted",
    "Outcome unknown": "Outcome unknown",
    "Failed": "Failed",
    "Error": "Error",
    "Approved": "Approved",
    "Rejected": "Rejected",
    "Completed": "Completed",
    "Fresh thread": "Fresh thread",
    "Token required": "Token required",
    "Status uncertain": "Status uncertain",
    "Host Required": "Host Required",
    "Unknown": "Unknown",
    "Refused": "Refused",
    "started": "Request admitted",
    "progress": "Still running",
    "waiting": "Pending",
    "completed": "Completed",
    "failed": "Failed",
  };
  var WORKFLOW_LABELS_VI = {
    questions: "Ask codebase",
    triage: "Triage issue",
    repair: "Fix bug",
    approval: "Inspect approval",
    recovery: "Task recovery",
    review: "Verified review",
  };
  var ACTIVITY_KIND_VI = {
    started: "admitted",
    progress: "in progress",
    waiting: "waiting",
    completed: "completed",
    failed: "failed",
  };
  var UNKNOWN_ERROR_VI = "An unexpected error occurred. Reload the current state before taking another action.";
  var APPROVAL_INVALID_VI = "Apply an operator token and enter a valid experiment ID.";
  var APPROVAL_BUSY_VI = "A repair is open. Inspect another experiment in a separate tab.";
  var TOKEN_REQUIRED_VI = "Apply an operator token before submitting.";
  var APPROVAL_INFO_TITLE_VI = "Inspect a pending approval";
  var APPROVAL_INFO_DESC_VI = "Enter the experiment ID below to read its current state. Inspect the action before approving or rejecting it.";
  var APPROVAL_WAITING_NOTE_VI = "Approval is pending. Inspect the exact action before deciding.";

  function displayStatus(label) {
    if (typeof label === "string" && Object.hasOwn(STATUS_LABELS_VI, label)) return STATUS_LABELS_VI[label];
    if (typeof label === "string" && label.startsWith("Running (")) return "Waiting for an update";
    return "Updating status";
  }

  function displayWorkflow(wf) {
    return typeof wf === "string" && Object.hasOwn(WORKFLOW_LABELS_VI, wf) ? WORKFLOW_LABELS_VI[wf] : "Unknown";
  }

  function displayKind(kind) {
    return typeof kind === "string" && Object.hasOwn(ACTIVITY_KIND_VI, kind) ? ACTIVITY_KIND_VI[kind] : "updating";
  }

  var SAFE_OWNER_MESSAGES_VI = {
    REVISION_DIRECTION_UNAVAILABLE: "This host cannot revise the direction (REVISION_DIRECTION_UNAVAILABLE). The task remains paused.",
    EXPERIMENT_ACTIVE: "A repair is active (EXPERIMENT_ACTIVE). Reload its state before continuing.",
    REAL_REPAIR_HOST_REQUIRED: "Repair host required (REAL_REPAIR_HOST_REQUIRED). Start Studio with --host or --target.",
    UPSTREAM_UNREACHABLE: "Unable to reach the host. Try again later.",
    UPSTREAM_UNCONFIGURED: "The host is not configured.",
    CONFLICTING_REPLAY: "The request key was reused with different content. Check the current state before submitting again.",
    INTAKE_BUSY: "A request is still running. Wait or check its status.",
  };
  var SAFE_CLIENT_MESSAGES_VI = {
    [APPROVAL_INVALID_VI]: APPROVAL_INVALID_VI,
    [APPROVAL_BUSY_VI]: APPROVAL_BUSY_VI,
    [TOKEN_REQUIRED_VI]: TOKEN_REQUIRED_VI,
    "Describe bug goal.": "Describe bug goal.",
    "INVALID_INPUT": "Check the submitted input (INVALID_INPUT).",
    "Check the submitted input (INVALID_INPUT).": "Check the submitted input (INVALID_INPUT).",
    "What would you like to fix?": "What would you like to fix?",
    "What happened?": "What happened?",
    "What did you expect?": "What did you expect?",
    "Submission outcome unknown. Check the session state before continuing.": "Submission outcome unknown. Check the session state before continuing.",
    "Provide observed behavior.": "Provide observed behavior.",
    "Provide expected behavior.": "Provide expected behavior.",
    "Control versions unavailable or changed. Reload owner state.": "Control versions unavailable or changed. Reload owner state.",
    "Control versions unavailable; reload first.": "Control versions unavailable; reload first.",
    "Repository choices unavailable. Apply an operator token and check the repair host.": "Repository choices unavailable. Apply an operator token and check the repair host.",
    "Choose an admitted repository.": "Choose an admitted repository.",
    "Choose an admitted check set.": "Choose an admitted check set.",
    "Project selection unavailable. Choose a project again, review your description and Send.": "Project selection unavailable. Choose a project again, review your description and Send.",
    "Select Fix bug and supply more detail. No task has started.": "Select Fix bug and supply more detail. No task has started.",
    "No question started. Choose a workflow or revise the request.": "No question started. Choose a workflow or revise the request.",
    "The result is still pending. Check the activity, then reload the state.": "The result is still pending. Check the activity, then reload the state.",
    "Unable to read the current assessment. Reload before answering. The request will not be retried automatically.": "Unable to read the current assessment. Reload before answering. The request will not be retried automatically.",
    "An event for a different workflow was rejected. Reload the task.": "An event for a different workflow was rejected. Reload the task.",
    "Unable to read the current assessment. Reopen the issue to try again.": "Unable to read the current assessment. Reopen the issue to try again.",
    "Submission outcome unknown. No task ID is available to look up. The request will not be retried automatically.": "Submission outcome unknown. No task ID is available to look up. The request will not be retried automatically.",
    "Activity receipt unavailable. Further actions are paused.": "Activity receipt unavailable. Further actions are paused.",
    "Submission outcome unknown. No newer version is recorded. Check the task, then reload its state.": "Submission outcome unknown. No newer version is recorded. Check the task, then reload its state.",
    "Unable to read the current task. Further actions are paused.": "Unable to read the current task. Further actions are paused.",
    "Repository, title and issue description are required.": "Repository, title and issue description are required.",
    "Request refused. Your draft is saved. Check the current task before submitting again.": "Request refused. Your draft is saved. Check the current task before submitting again.",
    "Submission outcome unknown. Check the current state before sending another request.": "Submission outcome unknown. Check the current state before sending another request.",
    "No repair started. Send a fresh description with the goal, actual and expected behavior. Remove sensitive details or ask the operator to check extraction.": "No repair started. Send a fresh description with the goal, actual and expected behavior. Remove sensitive details or ask the operator to check extraction.",
    "Draft cancelled. Send a fresh description to try again.": "Draft cancelled. Send a fresh description to try again.",
    "Approval changed. Reload and inspect the current action.": "Approval changed. Reload and inspect the current action.",
    "Refresh failed": "Refresh failed",
    "Refused": "Refused",
    "Outcome unknown. Inspect the new experiment in a separate tab.": "Outcome unknown. Inspect the new experiment in a separate tab.",
    "Activity stream access denied (401). Check the operator token before refreshing. Repair outcome unknown. Inspect the new experiment in a separate tab before continuing.":
      "Activity unavailable. Check the operator token. Repair outcome unknown. Inspect the new experiment in a separate tab before continuing.",
    "Activity stream access denied (403). Check the operator token before refreshing. Repair outcome unknown. Inspect the new experiment in a separate tab before continuing.":
      "Activity unavailable. Check the operator token. Repair outcome unknown. Inspect the new experiment in a separate tab before continuing.",
    "Outcome unknown. Inspect owner state before another action.": "Outcome unknown. Inspect owner state before another action.",
    "Invalid activity event. Refresh the state to unlock pending actions.": "Invalid activity event. Refresh the state to unlock pending actions.",
    "Invalid event stream. Pending actions are locked.": "Invalid event stream. Pending actions are locked.",
    "Incomplete event frame. Pending actions are locked.": "Incomplete event frame. Pending actions are locked.",
    "The activity stream disconnected after retries. Refresh the state before continuing.": "The activity stream disconnected after retries. Refresh the state before continuing.",
    "This browser does not support live updates.": "This browser does not support live updates.",
  };

  function hasUnsafeSecretOrStack(text) {
    if (memToken && text.includes(memToken)) return true;
    if (/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|Error):|\n\s+at\s+/u.test(text)) return true;
    if (/\b(?:Bearer\s+\S+|x-operator-token|data-provisional|revoked|preview\s+retracted)\b/iu.test(text)) return true;
    return false;
  }

  function formatSafeError(raw, status, code) {
    if (status === 401 || status === 403 || code === "FORBIDDEN_TOKEN" || code === "UNAUTHORIZED") {
      return "Access denied. Check the operator token and try again.";
    }
    if (status === 404 || status === 410 || code === "SESSION_EXPIRED" || code === "ACTIVITY_EXPIRED" || code === "SESSION_NOT_FOUND") {
      return "The record is unavailable or the session expired. Refresh the state or start again.";
    }
    if (status === 409 || code === "INTAKE_BUSY" || code === "EXPERIMENT_ACTIVE" || code === "CONFLICTING_REPLAY") {
      return "The state changed or another task is active. Reload before continuing.";
    }
    if (status === 429) {
      return "Request rate limited. Wait briefly and check again.";
    }
    if (status === 502 || status === 503 || code === "UPSTREAM_UNREACHABLE" || code === "UPSTREAM_UNCONFIGURED" || code === "REAL_REPAIR_HOST_REQUIRED") {
      return "The host is temporarily unavailable. Check the current state later to confirm the outcome.";
    }
    if (typeof code === "string" && Object.hasOwn(SAFE_OWNER_MESSAGES_VI, code)) return SAFE_OWNER_MESSAGES_VI[code];
    if (typeof raw !== "string") return UNKNOWN_ERROR_VI;
    var text = raw.trim();
    if (!text || hasUnsafeSecretOrStack(text)) return UNKNOWN_ERROR_VI;
    if (Object.hasOwn(SAFE_CLIENT_MESSAGES_VI, text)) return SAFE_CLIENT_MESSAGES_VI[text];
    if (text.startsWith("Outcome unknown. Inspect owner state before another action.")) return SAFE_CLIENT_MESSAGES_VI["Outcome unknown. Inspect owner state before another action."];
    var knownCode = Object.keys(SAFE_OWNER_MESSAGES_VI).find(function (k) { return text.startsWith(k + ":") || text === k; });
    if (knownCode) return SAFE_OWNER_MESSAGES_VI[knownCode];
    if (/^[A-Z0-9_:-]+$/u.test(text) || /^HTTP_\d+$/u.test(text)) return UNKNOWN_ERROR_VI;
    return UNKNOWN_ERROR_VI;
  }

  function isWaitingApprovalActive() {
    var appMode = state.repair.approval && state.repair.approval.control && state.repair.approval.control.mode;
    return Boolean(state.repair.experiment && state.repair.experiment.status === "waiting-approval" && (!appMode || appMode === "waiting"));
  }

  function effectiveDisplayStatus() {
    return isWaitingApprovalActive() ? "waiting-approval" : state.statusLabel;
  }

  function renderApprovalNotices(thread) {
    if (state.workflow === "approval" && !sliceHandlers[state.workflow]?.render) {
      var infoCard = h("div", "conv-card");
      infoCard.appendChild(h("strong", null, APPROVAL_INFO_TITLE_VI));
      infoCard.appendChild(h("p", "muted", APPROVAL_INFO_DESC_VI));
      thread.appendChild(infoCard);
    }
    if (isWaitingApprovalActive()) {
      var waitBadge = byId("conv-status-badge");
      if (waitBadge) waitBadge.textContent = displayStatus("waiting-approval");
      if (state.workflow === "repair") {
        var waitNote = h("div", "conv-card");
        waitNote.setAttribute("role", "status");
        waitNote.appendChild(h("p", "muted", APPROVAL_WAITING_NOTE_VI));
        thread.appendChild(waitNote);
      }
    }
  }

  function syncDefaultSubmitButton() {
    var btn = byId("conv-submit-btn");
    if (!btn || state.workflow === "triage" || state.workflow === "repair") return;
    btn.textContent = state.pendingSubmit || state.questions.routing ? "Sending…" : "Send";
  }

  function renderInspectorSummary() {
    var inspectorSummary = byId("conv-inspector-body");
    if (!inspectorSummary) return;
    clearEl(inspectorSummary);
    inspectorSummary.appendChild(
      h("div", "muted", "Host diagnostics (approval status stays visible): Workflow=" + displayWorkflow(state.workflow) + " · Status=" + displayStatus(effectiveDisplayStatus())),
    );
  }
`;

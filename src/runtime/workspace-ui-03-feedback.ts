/**
 * Display-only Vietnamese labels and safe error formatting for shared Studio feedback (UI-03).
 * Raw state.statusLabel, event codes, and API payloads remain unchanged for machine checks.
 */
export const CONVERSATION_FEEDBACK_VI = String.raw`
  var STATUS_LABELS_VI = {
    "Ready": "Sẵn sàng nhập",
    "Token Set": "Đã áp dụng mã truy cập",
    "No Token": "Chưa có mã truy cập",
    "Waiting for an update": "Đang chờ cập nhật",
    "Reconnecting...": "Đang kết nối lại…",
    "Stream Interrupted": "Mất kết nối luồng cập nhật",
    "Inspecting approval": "Đang xem phê duyệt",
    "Waiting for approval": "Đang chờ phê duyệt",
    "Waiting Approval": "Đang chờ phê duyệt",
    "waiting-approval": "Đang chờ phê duyệt",
    "Submitting...": "Đang gửi yêu cầu…",
    "Đang gửi…": "Đang gửi…",
    "Submitted": "Đã tiếp nhận yêu cầu",
    "Still running": "Đang xử lý",
    "Accounting pending": "Đang chờ ghi nhận chi phí",
    "Answered": "Đã trả lời",
    "Insufficient Evidence": "Thiếu bằng chứng",
    "Budget Exhausted": "Hết hạn mức",
    "Blocked": "Bị chặn",
    "Clarification Needed": "Cần bổ sung thông tin",
    "Needs information": "Cần bổ sung thông tin",
    "Assessing": "Đang phân tích vấn đề",
    "Assessed": "Đã có kết luận phân tích",
    "Session Expired": "Phiên đã hết hạn",
    "Interrupted": "Đã bị gián đoạn",
    "Outcome unknown": "Chưa rõ kết quả",
    "Failed": "Thất bại",
    "Error": "Có lỗi xảy ra",
    "Approved": "Đã phê duyệt",
    "Rejected": "Đã từ chối",
    "Completed": "Đã hoàn tất",
    "Fresh thread": "Cuộc trò chuyện mới",
    "Token required": "Cần mã truy cập",
    "Status uncertain": "Chưa rõ trạng thái",
    "Host Required": "Cần máy chủ sửa lỗi",
    "Unknown": "Chưa xác định",
    "Refused": "Bị từ chối",
    "started": "Đã tiếp nhận yêu cầu",
    "progress": "Đang xử lý",
    "waiting": "Đang chờ",
    "completed": "Đã hoàn tất",
    "failed": "Thất bại",
  };
  var WORKFLOW_LABELS_VI = {
    questions: "Hỏi về mã nguồn",
    triage: "Phân tích vấn đề",
    repair: "Sửa lỗi",
    approval: "Phê duyệt",
    recovery: "Khôi phục tác vụ",
    review: "Đánh giá mã nguồn",
  };
  var ACTIVITY_KIND_VI = {
    started: "đã tiếp nhận",
    progress: "đang xử lý",
    waiting: "đang chờ",
    completed: "đã hoàn tất",
    failed: "thất bại",
  };
  var UNKNOWN_ERROR_VI = "Đã xảy ra lỗi không xác định. Yêu cầu chưa được xác nhận hoàn tất; vui lòng tải lại trạng thái trước khi thao tác tiếp.";
  var APPROVAL_INVALID_VI = "Vui lòng áp dụng mã truy cập và nhập mã thử nghiệm hợp lệ trước khi tra cứu.";
  var APPROVAL_BUSY_VI = "Đang có phiên sửa lỗi mở. Hãy tra cứu thử nghiệm khác ở một thẻ trình duyệt riêng.";
  var TOKEN_REQUIRED_VI = "Vui lòng áp dụng mã truy cập trong mục Quyền truy cập trước khi gửi.";
  var APPROVAL_INFO_TITLE_VI = "Tra cứu yêu cầu chờ phê duyệt";
  var APPROVAL_INFO_DESC_VI = "Nhập mã thử nghiệm (experiment ID) ở biểu mẫu bên dưới để đọc trạng thái hiện tại. Quyết định phê duyệt hoặc từ chối chỉ được thực hiện riêng sau khi kiểm tra.";
  var APPROVAL_WAITING_NOTE_VI = "Yêu cầu đang chờ phê duyệt. Hãy kiểm tra đúng thao tác trước khi quyết định.";

  function displayStatus(label) {
    if (typeof label === "string" && Object.hasOwn(STATUS_LABELS_VI, label)) return STATUS_LABELS_VI[label];
    if (typeof label === "string" && label.startsWith("Running (")) return "Đang chờ cập nhật";
    return "Đang cập nhật trạng thái";
  }

  function displayWorkflow(wf) {
    return typeof wf === "string" && Object.hasOwn(WORKFLOW_LABELS_VI, wf) ? WORKFLOW_LABELS_VI[wf] : "Chưa xác định";
  }

  function displayKind(kind) {
    return typeof kind === "string" && Object.hasOwn(ACTIVITY_KIND_VI, kind) ? ACTIVITY_KIND_VI[kind] : "đang cập nhật";
  }

  var SAFE_OWNER_MESSAGES_VI = {
    REVISION_DIRECTION_UNAVAILABLE: "Máy chủ không hỗ trợ chỉnh sửa chỉ đạo (REVISION_DIRECTION_UNAVAILABLE). Tác vụ vẫn đang tạm dừng.",
    EXPERIMENT_ACTIVE: "Đang có thử nghiệm hoạt động (EXPERIMENT_ACTIVE). Vui lòng tải lại hoặc kiểm tra thử nghiệm hiện tại.",
    REAL_REPAIR_HOST_REQUIRED: "Chưa kết nối máy chủ sửa lỗi (REAL_REPAIR_HOST_REQUIRED). Hãy khởi động Studio với --host hoặc --target.",
    UPSTREAM_UNREACHABLE: "Không thể kết nối máy chủ xử lý. Vui lòng thử lại sau.",
    UPSTREAM_UNCONFIGURED: "Máy chủ xử lý chưa được cấu hình.",
    CONFLICTING_REPLAY: "Yêu cầu trùng khóa nhưng khác nội dung. Vui lòng kiểm tra trạng thái trước khi gửi mới.",
    INTAKE_BUSY: "Đang có yêu cầu đang xử lý. Vui lòng chờ hoặc kiểm tra trạng thái hiện tại.",
  };
  var SAFE_CLIENT_MESSAGES_VI = {
    "Describe bug goal.": "Vui lòng mô tả mục tiêu sửa lỗi.",
    "Provide observed behavior.": "Vui lòng nhập hành vi thực tế đang gặp.",
    "Provide expected behavior.": "Vui lòng nhập hành vi mong đợi.",
    "Control versions unavailable or changed. Reload owner state.": "Phiên bản điều khiển không có hoặc đã thay đổi. Hãy tải lại trạng thái.",
    "Control versions unavailable; reload first.": "Chưa có thông tin phiên bản điều khiển; vui lòng tải lại trạng thái trước.",
    "Repository choices unavailable. Apply an operator token and check the repair host.": "Chưa tải được danh sách kho mã. Hãy áp dụng mã truy cập và kiểm tra máy chủ sửa lỗi.",
    "Choose an admitted repository.": "Vui lòng chọn kho mã nguồn đã được cấp phép.",
    "Choose an admitted check set.": "Vui lòng chọn bộ kiểm tra đã được cấp phép.",
    "Project selection unavailable. Choose a project again, review your description and Send.": "Lựa chọn dự án không còn khả dụng. Hãy chọn lại dự án, xem lại mô tả rồi gửi.",
    "No repair started. Send a fresh description with the goal, actual and expected behavior. Remove sensitive details or ask the operator to check extraction.": "Chưa bắt đầu sửa lỗi. Hãy gửi mô tả mới gồm mục tiêu, hành vi thực tế và mong đợi. Loại bỏ thông tin nhạy cảm hoặc kiểm tra cấu hình trích xuất.",
    "Draft cancelled. Send a fresh description to try again.": "Đã hủy bản nháp. Gửi mô tả mới để thử lại.",
    "Approval changed. Reload and inspect the current action.": "Thông tin phê duyệt đã thay đổi. Vui lòng tải lại và kiểm tra thao tác hiện tại.",
    "Refresh failed": "Không thể làm mới trạng thái. Vui lòng thử lại.",
    "Refused": "Yêu cầu bị từ chối. Vui lòng kiểm tra trạng thái hiện tại.",
    "Outcome unknown. Inspect the new experiment in a separate tab.": "Chưa rõ kết quả. Hãy kiểm tra thử nghiệm mới ở một thẻ trình duyệt riêng.",
    "Outcome unknown. Inspect owner state before another action.": "Chưa rõ kết quả. Vui lòng kiểm tra trạng thái từ hệ thống trước khi thao tác tiếp.",
  };

  function hasUnsafeSecretOrStack(text) {
    if (memToken && text.includes(memToken)) return true;
    if (/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|Error):|\n\s+at\s+/u.test(text)) return true;
    if (/\b(?:Bearer\s+\S+|x-operator-token|data-provisional|revoked|preview\s+retracted)\b/iu.test(text)) return true;
    return false;
  }

  function formatSafeError(raw, status, code) {
    if (status === 401 || status === 403 || code === "FORBIDDEN_TOKEN" || code === "UNAUTHORIZED") {
      return "Thiếu quyền truy cập. Vui lòng kiểm tra mã truy cập trong mục Quyền truy cập rồi thử lại.";
    }
    if (status === 404 || status === 410 || code === "SESSION_EXPIRED" || code === "ACTIVITY_EXPIRED" || code === "SESSION_NOT_FOUND") {
      return "Dữ liệu không còn khả dụng hoặc phiên đã hết hạn. Vui lòng làm mới trạng thái hoặc bắt đầu lại.";
    }
    if (status === 409 || code === "INTAKE_BUSY" || code === "EXPERIMENT_ACTIVE" || code === "CONFLICTING_REPLAY") {
      return "Trạng thái hiện tại đã thay đổi hoặc đang có tác vụ khác chạy. Hãy tải lại trạng thái trước khi thao tác tiếp.";
    }
    if (status === 429) {
      return "Hệ thống đang giới hạn tần suất yêu cầu. Vui lòng chờ một lát rồi kiểm tra lại.";
    }
    if (status === 502 || status === 503 || code === "UPSTREAM_UNREACHABLE" || code === "UPSTREAM_UNCONFIGURED" || code === "REAL_REPAIR_HOST_REQUIRED") {
      return "Máy chủ xử lý tạm thời không khả dụng. Yêu cầu chưa được xác nhận hoàn tất; vui lòng thử làm mới sau.";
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
    if (/[àáảãạăắằẳẵặâấầẩẫậđèéẻẽẹêếềểễệìíỉĩịòóỏõọôốồổỗộơớờởỡợùúủũụưứừửữựỳýỷỹỵ]/iu.test(text)) return text;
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
    btn.textContent = state.pendingSubmit || state.questions.routing ? "Đang gửi…" : "Gửi";
  }

  function renderInspectorSummary() {
    var inspectorSummary = byId("conv-inspector-body");
    if (!inspectorSummary) return;
    clearEl(inspectorSummary);
    inspectorSummary.appendChild(
      h("div", "muted", "Chẩn đoán máy chủ (không ẩn trạng thái phê duyệt): Luồng=" + displayWorkflow(state.workflow) + " · Trạng thái=" + displayStatus(effectiveDisplayStatus())),
    );
  }
`;

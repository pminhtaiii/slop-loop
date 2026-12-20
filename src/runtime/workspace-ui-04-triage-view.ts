/**
 * Display-only Vietnamese labels, project-name lookup, and assessment rendering helpers for UI-04 triage.
 * Embedded directly into CONVERSATION_TRIAGE_SCRIPT so standalone shells keep full behavior.
 */
export const TRIAGE_VIEW_HELPERS = String.raw`
    function fixedProjectName() {
      var attr = document.body && document.body.getAttribute && document.body.getAttribute('data-repository-name');
      if (typeof attr === 'string' && attr.trim()) return attr.trim();
      var note = document.querySelector && document.querySelector('.conv-sidebar .muted');
      var txt = note && typeof note.textContent === 'string' ? note.textContent.trim() : '';
      return txt.replace(/^(?:Triage repository|Kho phân tích)\s*:\s*/u, '').trim();
    }
    function mapClass(val) {
      var map = { defect: 'Lỗi phần mềm', bug: 'Lỗi phần mềm', enhancement: 'Cải tiến', feature: 'Tính năng', question: 'Câu hỏi', docs: 'Tài liệu', documentation: 'Tài liệu', undetermined: 'Chưa xác định' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] + ' (' + val + ')' : String(val || 'Chưa xác định');
    }
    function mapDest(val) {
      var map = { 'uc03-repair': 'Đề xuất Sửa lỗi', repair: 'Đề xuất Sửa lỗi', 'uc02-question': 'Hỏi về mã nguồn', 'needs-info': 'Cần bổ sung thông tin', 'human-review': 'Xem xét thủ công', undetermined: 'Chưa xác định' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] + ' (' + val + ')' : String(val || 'Chưa xác định');
    }
    function mapBasis(val) {
      var map = { observation: 'Quan sát', inference: 'Suy luận', hypothesis: 'Giả thuyết', fact: 'Sự kiện đã kiểm chứng' };
      return typeof val === 'string' && Object.hasOwn(map, val) ? map[val] : 'Nhận định';
    }
    function hasRepoLocation(c) {
      return !!(c && c.kind === 'repository' && c.repository && typeof c.repository.path === 'string' && c.repository.path.trim() &&
        Number.isSafeInteger(c.repository.startLine) && c.repository.startLine >= 1 &&
        Number.isSafeInteger(c.repository.endLine) && c.repository.endLine >= c.repository.startLine);
    }
    function renderAssessmentCards(ctx, thread, result, card) {
      if (result.controlled) card(ctx, thread, 'Dữ liệu kiểm soát cục bộ', ['Dữ liệu từ máy chủ kiểm soát; không chứng minh chất lượng mô hình thực tế.']);
      if (result.status !== 'assessed' && result.status !== 'needs-info') {
        card(ctx, thread, 'Chưa thể đọc kết quả phân tích', [result.message || 'Chưa rõ kết quả. Vui lòng tải lại tác vụ hiện tại trước khi thao tác tiếp. Hệ thống không tự gửi lại.']);
        return;
      }
      var summary = card(ctx, thread, result.status === 'needs-info' ? 'Cần bổ sung thông tin' : 'Kết luận phân tích', [
        'Phân loại: ' + mapClass(result.classification.value),
        'Đề xuất luồng: ' + mapDest(result.destination.value),
      ]);
      (result.destination.rationale || []).forEach(function (line) { summary.appendChild(ctx.h('p', null, line)); });
      var sev = result.severity.value === 'undetermined' ? 'Chưa xác định' : result.severity.value;
      card(ctx, thread, 'Mức ưu tiên và tác động', [
        'Mức ưu tiên: ' + sev,
        'Chức năng: ' + (result.severity.functionality.known ? '' : 'Chưa rõ — ') + result.severity.functionality.summary,
        'Người dùng bị ảnh hưởng: ' + (result.severity.affectedUsers.known ? '' : 'Chưa rõ — ') + result.severity.affectedUsers.summary,
        'Cách khắc phục tạm: ' + (result.severity.workaround.known ? '' : 'Chưa rõ — ') + result.severity.workaround.summary,
      ]);
      result.assertions.forEach(function (a) {
        card(ctx, thread, mapBasis(a.basis), [a.text, a.evidenceIds.length ? 'Căn cứ: ' + a.evidenceIds.join(', ') : 'Chưa có bằng chứng kèm theo']);
      });
      if (result.uncertainties.length) card(ctx, thread, 'Điểm chưa chắc chắn', result.uncertainties);
      result.citations.forEach(function (c) {
        var source = card(ctx, thread, c.kind === 'repository' ? 'Nguồn mã nguồn đã xác minh' : 'Bằng chứng do người báo cáo cung cấp', [c.id]);
        if (hasRepoLocation(c)) {
          source.appendChild(ctx.h('p', 'mono', c.repository.path + ':' + c.repository.startLine + '-' + c.repository.endLine));
          var details = ctx.h('details', 'conv-artifact');
          details.appendChild(ctx.h('summary', 'conv-artifact-head', c.preview ? 'Xem đoạn mã' : 'Đoạn mã bị ẩn'));
          if (c.preview) details.appendChild(ctx.h('pre', null, c.preview));
          else details.appendChild(ctx.h('p', null, 'Hệ thống giữ kín đoạn mã này và không suy diễn nội dung.'));
          source.appendChild(details);
        }
      });
      var nextLines = [];
      if (result.questions.length) {
        result.questions.forEach(function (q) {
          nextLines.push('Câu hỏi bổ sung: ' + q.text);
          if (q.reason) nextLines.push('Lý do: ' + q.reason);
        });
        nextLines.push('Trả lời câu hỏi ở ô bên dưới để tiếp tục trên cùng tác vụ.');
      }
      nextLines.push('Chỉ mang tính khuyến nghị. Hệ thống không tự chuyển sang Sửa lỗi; hãy chọn luồng tiếp theo một cách tường minh.');
      card(ctx, thread, 'Bước tiếp theo', nextLines);
    }
`;

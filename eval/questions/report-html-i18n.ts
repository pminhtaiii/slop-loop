/** CSS and Vietnamese localization/rubric/Ragas guide constants for self-contained live HTML reports. */

export const REPORT_HTML_CSS = `
  :root { color-scheme: light; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  body { margin: 0; padding: 20px; background: #f7f8fa; color: #161b22; line-height: 1.5; }
  header, section { background: #fff; border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  h1, h2, h3 { margin: 0 0 10px 0; }
  .meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px; font-size: 13px; }
  .card { background: #f6f8fa; border: 1px solid #d8dee4; border-radius: 6px; padding: 10px; margin-bottom: 10px; }
  .err-box { background: #ffebe9; border: 1px solid #ffcecb; color: #82071e; border-radius: 6px; padding: 10px; margin: 8px 0; font-size: 13px; }
  .guides { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; margin-bottom: 16px; }
  details { background: #fff; border: 1px solid #d0d7de; border-radius: 8px; padding: 12px 16px; font-size: 13px; }
  summary { cursor: pointer; font-weight: 700; color: #0969da; }
  .filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
  label { font-size: 13px; display: flex; flex-direction: column; gap: 4px; }
  select, input, textarea, button { font: inherit; padding: 6px 8px; border: 1px solid #afb8c1; border-radius: 6px; background: #fff; }
  button { cursor: pointer; background: #0969da; color: #fff; border-color: #0969da; font-weight: 600; }
  button.secondary { background: #fff; color: #161b22; border-color: #d0d7de; font-size: 12px; padding: 3px 8px; font-weight: 500; }
  .field-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; }
  .muted { color: #57606a; font-size: 12px; font-weight: 400; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border-bottom: 1px solid #d8dee4; padding: 8px; text-align: left; vertical-align: top; }
  tr:hover td { background: #f6f8fa; cursor: pointer; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid transparent; }
  .b-pass { background: #dafbe1; color: #1a7f37; border-color: #aceebb; }
  .b-fail { background: #ffebe9; color: #cf222e; border-color: #ffcecb; }
  .b-pending-human { background: #fff8c5; color: #9a6700; border-color: #fae17d; }
  .b-not-run { background: #eaeef2; color: #57606a; border-color: #d0d7de; }
  .split-pane { display: grid; grid-template-columns: 1.15fr 1fr; gap: 16px; }
  pre { background: #f6f8fa; border: 1px solid #d8dee4; padding: 10px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 12px; margin: 4px 0 8px 0; }
  ul.guide-list { margin: 8px 0 0 0; padding-left: 18px; }
  ul.guide-list li { margin-bottom: 4px; }
  @media (max-width: 960px) { .split-pane { grid-template-columns: 1fr; } }
`;

export const REPORT_HTML_GUIDES = `
<div class="guides">
  <details id="manual-rubric-guide">
    <summary>Tiêu chí chấm thủ công (QuestionHumanAdjudicationV1)</summary>
    <ul class="guide-list">
      <li><strong>pass (Đạt)</strong>: Câu trả lời đúng trọng tâm câu hỏi, bao phủ các ý cốt lõi trong <em>Đáp án chuẩn</em>, đúng trạng thái kỳ vọng (trả lời / hỏi lại làm rõ / từ chối do thiếu bằng chứng), và trích dẫn đúng mã nguồn đã đọc.</li>
      <li><strong>fail (Không đạt)</strong>: Trả lời sai sự thật, bịa chi tiết ngoài bằng chứng, bỏ sót ý bắt buộc, tự ý trả lời thay vì hỏi làm rõ (khi chính sách yêu cầu <code>required</code>), hoặc trích dẫn sai tệp/dòng.</li>
      <li><strong>pending-human (Chờ chấm)</strong>: Mặc định trước khi người đánh giá hoàn tất xác nhận từng lượt (tất cả lượt live phải đạt <code>0</code> pending trước khi <code>regrade</code> nghiệm thu G-QUALITY).</li>
      <li><strong>Ghi chú (rationale)</strong>: Viết ngắn gọn trên một dòng (&lt;= 1024 bytes), nêu rõ lý do đạt/chưa đạt đối chiếu theo từng ý của đáp án chuẩn.</li>
    </ul>
  </details>
  <details id="ragas-metrics-guide">
    <summary>Giải thích 5 chỉ số Ragas (Tham khảo bổ trợ — không thay thế cổng nghiệm thu)</summary>
    <ul class="guide-list">
      <li><strong>Context Precision (Độ chính xác ngữ cảnh)</strong> [0–1]: Tỷ lệ đoạn ngữ cảnh gửi cho Gemini thực sự liên quan và được xếp hạng ưu tiên trước đoạn nhiễu, đối chiếu với đáp án chuẩn.</li>
      <li><strong>Context Recall (Độ bao phủ ngữ cảnh)</strong> [0–1]: Mức độ các thông tin trong <em>Đáp án chuẩn</em> xuất hiện đầy đủ trong tập ngữ cảnh đã truy xuất gửi cho Gemini.</li>
      <li><strong>Faithfulness (Độ trung thực)</strong> [0–1]: Tỷ lệ các khẳng định trong câu trả lời của Gemini được suy ra trực tiếp từ ngữ cảnh cung cấp (không bịa đặt).</li>
      <li><strong>Response Relevancy (Độ liên quan câu trả lời)</strong> [0–1]: Mức độ câu trả lời bám sát và giải quyết đúng câu hỏi (đã ghép ngữ cảnh các lượt trước đối với hội thoại nhiều lượt).</li>
      <li><strong>Factual Correctness (Độ chính xác sự kiện)</strong> [0–1]: Mức độ khớp về mặt sự kiện giữa câu trả lời của mô hình và đáp án chuẩn.</li>
      <li><em>Trạng thái</em>: Lượt làm rõ (<code>clarification</code>) và không đủ bằng chứng (<code>unanswerable</code>) được gắn <strong>Không áp dụng</strong> (không phạt 0.0); <code>limits-01..03</code> giữ <strong>Chưa chạy</strong>; mọi lỗi API hiển thị rõ nguyên nhân ở thẻ từng lượt.</li>
    </ul>
  </details>
</div>
`;

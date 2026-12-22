# 05: UC-02 · Hỏi đáp, lịch sử và trích dẫn mã nguồn

**What to build:** Tôi muốn đặt câu hỏi, xem đúng nguồn và hỏi tiếp mà không mất ngữ cảnh. Hiện dự án, trạng thái chỉ đọc và ví dụ câu hỏi có thể điền nhưng không tự gửi. Gom trích dẫn theo câu trả lời. Dịch lịch sử, nhãn nguồn và khôi phục phiên. Giữ nhánh dùng chung của syncRagShell cho các UC khác.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-05

Trong src/runtime/ chỉ sửa workspace-ui-conversation-questions.ts, studio-rag-chat.ts. Kiểm thử riêng ở tests/runtime/unit/workspace-ui-conversation-questions.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-05.

### Nghiệm thu

- [ ] Hỏi hai lượt trên cùng repo, mở và đóng trích dẫn bằng bàn phím, trả focus đúng chỗ. Chuyển phiên không lẫn nguồn. Không hiển thị trích dẫn giả khi thiếu bằng chứng.
- [ ] Mô phỏng lỗi gửi và phiên hết hạn. Giải thích rõ cách làm mới hoặc tạo câu hỏi mới, không tự gửi lại, không báo thành công cho kết quả bị chặn.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/workspace-ui-conversation-questions.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

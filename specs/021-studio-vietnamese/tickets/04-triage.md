# 04: UC-01 · Phân tích vấn đề bằng mô tả tự nhiên

**What to build:** Tôi muốn mô tả lỗi, trả lời câu hỏi bổ sung và hiểu kết luận ngay trong cùng một hội thoại. Bỏ thẻ hướng dẫn thừa. Tiêu đề ngắn và ô mô tả có ví dụ. Hiển thị dự án đã nhận bằng tên khi có, mã nội bộ trong chi tiết. Nếu chưa có đích cố định, giữ cách chọn hợp lệ. Tách kết luận, mức ưu tiên, căn cứ và bước tiếp theo.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-04

Trong src/runtime/ chỉ sửa workspace-ui-conversation-triage.ts. Kiểm thử riêng ở tests/runtime/unit/workspace-ui-conversation-triage.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-04.

### Nghiệm thu

- [ ] Gửi một báo cáo hợp lệ rồi bổ sung thông tin, giữ đúng tác vụ. Kiểm tra kết quả có và không có bằng chứng, chỉ cho mở nguồn có thật.
- [ ] Thiếu dữ liệu hoặc mất kết nối có hướng dẫn tiếng Việt, giữ bản nháp khi an toàn. Không tự chuyển sang sửa lỗi hay gán sai kho.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/workspace-ui-conversation-triage.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

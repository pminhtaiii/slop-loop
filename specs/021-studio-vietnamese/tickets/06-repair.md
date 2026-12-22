# 06: UC-03 và UC-05 · Một ô mô tả lỗi, phê duyệt rõ ràng

**What to build:** Tôi muốn bắt đầu sửa lỗi bằng một mô tả và tự quyết định trước khi Agent thực hiện hành động cần quyền. Ưu tiên cao nhất. Mở Sửa lỗi chỉ thấy ô “Bạn muốn sửa lỗi gì?”, tên dự án đã xác nhận nếu có và nút tiếp tục. Hỏi tại chỗ “Đã xảy ra điều gì?” và “Bạn mong đợi điều gì?” khi thiếu. Giữ cả luồng thủ công và tiếp nhận tự động khi được bật. Chọn từ danh mục hợp lệ nếu nhiều lựa chọn. Thu gọn lệnh kiểm thử, tiêu chí và tham chiếu vào Nâng cao.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-06

Trong src/runtime/ chỉ sửa workspace-ui-conversation-repair.ts, workspace-ui-conversation-intake.ts, workspace-ui-repair-actions.ts, workspace-ui-repair-outcome.ts. Kiểm thử riêng ở tests/runtime/unit/workspace-ui-conversation-repair.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-06.

### Nghiệm thu

- [ ] Ảnh ban đầu không có lưới bảy ô. Thử danh mục rỗng, một và nhiều lựa chọn. Không tự bịa giá trị, không gửi khi thiếu dữ liệu. Giữ bản nháp khi mở Nâng cao, gửi đúng một lần với payload hợp lệ sau xác nhận.
- [ ] Thẻ duyệt nêu hành động, phạm vi, rủi ro có căn cứ. Chấp thuận và Từ chối là hai thao tác riêng. Chỉ xem không tự quyết định. Phiên bản cũ, mất quyền hoặc đang gửi phải khóa quyết định. Kiểm tra cả đường mở từ Phê duyệt và từ Sửa lỗi.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/workspace-ui-conversation-repair.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

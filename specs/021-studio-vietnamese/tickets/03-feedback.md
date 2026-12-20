# 03: Trạng thái, tiến trình và xử lý lỗi trong hội thoại

**What to build:** Tôi muốn biết Agent đang làm gì, đã dừng ở đâu và có thể thao tác gì tiếp theo. Dịch cả nút Gửi khi thay đổi trạng thái. Dịch văn bản động chung gồm tiêu đề, trạng thái, thanh tiến trình, lỗi, bộ chọn dự án, hướng dẫn tra cứu phê duyệt. Ánh xạ khi hiển thị, không đổi giá trị máy. Sẵn sàng nhập khác với đã kết nối. Giữ nguyên kiểm tra nguồn, thứ tự, thời gian và giới hạn dữ liệu xem trước.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-03

Trong src/runtime/ chỉ sửa workspace-ui-conversation-script.ts, workspace-ui-conversation-stream.ts, workspace-ui-conversation-steps.ts, workspace-ui-conversation-auto.ts, workspace-ui-conversation-targets.ts, workspace-ui-conversation-commentary.ts, workspace-ui-conversation-preview.ts. Kiểm thử riêng ở tests/runtime/unit/studio-feedback-vi.test.ts (tạo mới). Cập nhật kiểm tra nhãn tiến trình trong tests/runtime/unit/workspace-ui-conversation-steps.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-03.

### Nghiệm thu

- [ ] Mô phỏng chờ, tiến độ, thành công, gián đoạn rồi kết nối lại. Không nhân đôi sự kiện hay gửi lại lệnh. Trạng thái chờ duyệt luôn hiện, lỗi có hướng dẫn khả thi và được đọc bởi công nghệ hỗ trợ.
- [ ] Dữ liệu cũ, thiếu quyền hoặc máy chủ không khả dụng không được báo hoàn thành. Mã lạ có thông báo chung an toàn. Không hiển thị nội dung ngoại lệ, token hoặc bản xem trước đã thu hồi.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/studio-feedback-vi.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

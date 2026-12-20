# 02: Điều hướng tiếng Việt và thiết lập gọn

**What to build:** Tôi muốn nhận ra sáu chức năng, dự án và nơi đổi cài đặt mà không gặp biểu mẫu kỹ thuật thường trực. Đặt lang=vi. Dùng SVG nét 1.75 trong nút có tên, aria-hidden cho SVG. Giữ thứ tự và data-conv-wf. Dịch nút tạo mới, nhãn tĩnh, form tra cứu, chế độ, cảnh báo gửi dữ liệu ra ngoài, liên kết /workspace. Thu gọn Quyền truy cập và Chi tiết kỹ thuật, giữ xác thực trong bộ nhớ.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-02

Trong src/runtime/ chỉ sửa workspace-ui-conversation-html.ts. Kiểm thử riêng ở tests/runtime/unit/studio-shell-vi.test.ts (tạo mới). Cập nhật kỳ vọng nhãn tĩnh trong tests/runtime/integration/workspace-ui-activity-contract.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-02.

### Nghiệm thu

- [ ] Đi qua sáu mục bằng bàn phím, đúng aria-pressed và form. Chỉ một nút tạo mới phù hợp hiện ra. Kiểm tra nhãn tĩnh trong HTML kết xuất trước khi gắn sự kiện. Nhãn động sau tích hợp do 03–07 kiểm tra.
- [ ] Thay giao diện, mở lại thiết lập, thử thiếu quyền và chế độ tự động nếu có. Token không vào URL, lịch sử hoặc lưu trữ, cảnh báo vẫn hiện trước khi gửi.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/studio-shell-vi.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

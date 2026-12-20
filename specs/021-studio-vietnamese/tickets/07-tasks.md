# 07: UC-04 và UC-06 · Khôi phục và đánh giá theo tác vụ

**What to build:** Tôi muốn mở lại tác vụ và đọc kết quả kiểm tra đúng phiên bản mà không phải nhớ mã khi đã có lịch sử. Dịch nhãn nút tra cứu động cho cả hai mục. Tận dụng lịch sử trong thẻ hiện tại. Hướng dẫn tìm mã khi lịch sử rỗng, giữ tra cứu thủ công. Hiện trạng thái và hành động hợp lệ trước chi tiết. Với đánh giá, nhóm nhận xét theo mức độ và vị trí, hiển thị phiên bản rõ ràng.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-07

Trong src/runtime/ chỉ sửa studio-conversation.ts. Kiểm thử riêng ở tests/runtime/unit/studio-conversation.test.ts.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-07.

### Nghiệm thu

- [ ] Tra cứu, chọn lại tác vụ gần đây, chuyển giữa hai mục rồi tải lại trang. Không trộn lịch sử hoặc tự chạy lại tác vụ. Khi không có lịch sử vẫn nhập được mã.
- [ ] Thử sai mã, thiếu quyền, sai phiên bản, chưa có đánh giá và có kết quả. Luôn phân biệt chưa đánh giá với không có phát hiện. Không cấp thêm quyền hay tạo quyết định từ màn hình xem.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/studio-conversation.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

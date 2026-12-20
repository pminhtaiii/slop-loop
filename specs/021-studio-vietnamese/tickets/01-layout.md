# 01: Bố cục thích ứng và nhận diện Studio

**What to build:** Trên cả sáu màn hình, tôi muốn đọc nội dung và thao tác thuận tiện từ điện thoại đến máy chiếu. Dùng DOM hiện tại. Cột trái 248px, thanh trên 56px, nội dung và ô nhập cùng trục tối đa 880px. Dưới 760px chuyển điều hướng thành hàng cuộn riêng, không đè hội thoại. Dùng biến màu sẵn có, bỏ biểu tượng ký tự giả khi có SVG.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-01

Trong src/runtime/ chỉ sửa workspace-ui-conversation-style.ts, studio-rag-style.ts, studio-task-style.ts. Kiểm thử riêng ở tests/runtime/unit/studio-layout-vi.test.ts (tạo mới).

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-01.

### Nghiệm thu

- [ ] Chuyển qua sáu mục ở 390×844 và 1366×768, nút gửi và điều hướng luôn tới được, trang không cuộn ngang. Mã dài chỉ cuộn trong khối mã.
- [ ] Kiểm tra ba giao diện paper/slate/obsidian, focus rõ, chữ thường tương phản ≥4.5:1. Khi zoom 200% vẫn đến được cả hai nút quyết định và lỗi.
- [ ] Nhãn do phần này tạo dùng tiếng Việt. Kiểm tra bằng bàn phím ở 390×844 và 1366×768, có ảnh hoặc bằng chứng trước và sau đã che dữ liệu riêng, gồm trường hợp bình thường và lỗi. Chạy `node --test tests/runtime/unit/studio-layout-vi.test.ts` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

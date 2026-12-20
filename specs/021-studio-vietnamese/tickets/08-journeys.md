# 08: Kiểm thử trình duyệt xuyên suốt sáu chức năng

**What to build:** Tôi muốn các hành trình đang chạy vẫn được kiểm tra khi giao diện chuyển sang tiếng Việt. Ưu tiên tích hợp sớm. Dùng ID, data-conv-wf, role và phạm vi form ổn định cho thao tác. Giữ kiểm tra tên truy cập, nội dung và ý nghĩa bằng bộ kỳ vọng theo trạng thái từng màn hình trước và sau dịch. Không dùng khớp tùy ý. Cho kiểm thử mở Nâng cao hoặc bước bổ sung khi giao diện mới có mặt.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

### Phạm vi độc quyền UI-08

Không sửa src. Chỉ sở hữu tests/runtime/integration/studio-*.browser.mjs, studio-auto*.test.ts, studio-targets.test.ts, studio-intake.test.ts và studio-intake-fixture.ts trong cùng thư mục, tests/runtime/support/conversation-triage-browser.mjs. Chỉ sửa kiểm tra giao diện liên quan.

Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.

### Quy ước chung

Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

01 phụ trách CSS, 02 HTML tĩnh và nhãn form, 03 trạng thái động chung và hướng dẫn tra cứu phê duyệt, 04 phân tích, 05 hỏi đáp, 06 sửa lỗi và thẻ duyệt, 07 khôi phục và đánh giá, 08 kiểm thử trình duyệt dùng chung. Dùng DOM, class và API hiện có, không chờ vé khác. Mỗi người mở PR riêng và ghi mã UI-08.

### Nghiệm thu

- [ ] Chạy bộ trình duyệt có kiểm soát trên development và chạy lại khi ghép các PR. Kiểm tra đủ sáu mục, chờ duyệt, từ chối, mất kết nối, hiển thị trích dẫn, khôi phục, đánh giá. Không bỏ assertion, không skip lỗi, không dùng LLM thật.
- [ ] Dựng biến thể nhãn Việt bằng fixture trên bản gốc. Kiểm thử phải bắt được nút mất tên, sai hành động hoặc sai trạng thái khóa. Sau tích hợp kiểm tra nhãn sản phẩm bằng tiếng Việt.
- [ ] Chạy với Playwright và Chrome cục bộ. Ghi kết quả trên bản gốc và biến thể nhãn Việt dựng bằng fixture. Chạy lại sau tích hợp trong bước nghiệm thu chung. Chạy `node tests/runtime/integration/studio-conversation.browser.mjs` và `pnpm typecheck`. Không hạ tiêu chí kiểm thử.

### Cách thử

Dùng `pnpm run ui:standalone` để xem bố cục, kiểm tra hành vi qua máy chủ thử nghiệm của Studio. Không gửi khóa, dữ liệu người dùng hay nội dung riêng tư lên GitHub.

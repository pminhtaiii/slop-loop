# Studio tiếng Việt cho sáu luồng hiện có

## Problem Statement

Người dùng phải hiểu mã nội bộ, đọc nhãn trộn hai ngôn ngữ và điền bảy trường trước khi hiểu cách sửa lỗi. Trạng thái sẵn sàng nhập dễ bị hiểu là hệ thống đã kết nối.

## Solution

Duy trì sáu điểm vào trong cùng một không gian, hiển thị thông tin theo bước và đưa quyết định có tác động lên trước chi tiết kỹ thuật. Giữ 6 mục theo thứ tự Hỏi về mã nguồn · Phân tích vấn đề · Sửa lỗi · Phê duyệt · Khôi phục tác vụ · Đánh giá mã nguồn. Chỉ dịch nội dung do Studio tạo. Giữ mã, đường dẫn, định danh, dữ liệu người dùng và phản hồi gốc. Dùng biến --bg, --surface, --fg, --muted, --accent, --bad sẵn có, nút chính cam #C2410C chữ trắng, bán kính 12px, khoảng cách bội 4px, chữ thân 15px. Một hành động chính mỗi bước.

## User Stories

1. Trên cả sáu màn hình, tôi muốn đọc nội dung và thao tác thuận tiện từ điện thoại đến máy chiếu.
2. Tôi muốn nhận ra sáu chức năng, dự án và nơi đổi cài đặt mà không gặp biểu mẫu kỹ thuật thường trực.
3. Tôi muốn biết Agent đang làm gì, đã dừng ở đâu và có thể thao tác gì tiếp theo.
4. Tôi muốn mô tả lỗi, trả lời câu hỏi bổ sung và hiểu kết luận ngay trong cùng một hội thoại.
5. Tôi muốn đặt câu hỏi, xem đúng nguồn và hỏi tiếp mà không mất ngữ cảnh.
6. Tôi muốn bắt đầu sửa lỗi bằng một mô tả và tự quyết định trước khi Agent thực hiện hành động cần quyền.
7. Tôi muốn mở lại tác vụ và đọc kết quả kiểm tra đúng phiên bản mà không phải nhớ mã khi đã có lịch sử.
8. Tôi muốn các hành trình đang chạy vẫn được kiểm tra khi giao diện chuyển sang tiếng Việt.

## Implementation Decisions

Mỗi chuyện người dùng ứng với vé cùng số trong tickets/. Quyền và phạm vi theo [quyết định](contracts/decisions.md). Xuất phát từ development, nhánh riêng. Giữ ID, data-*, tên trường, giá trị máy, API, quyền, chi phí và cơ chế chống gửi lặp. Không sửa backend, không thay đổi logic nghiệp vụ, không gọi dịch vụ thật trong test giao diện. Khi đụng file ngoài phạm vi hãy báo người phụ trách. Tách module riêng theo tiền tố vé nếu chạm giới hạn 20.000 byte.
Mỗi vé chạy với DOM, biến CSS và API hiện tại. 01 trang trí các lớp sẵn có. 02 sở hữu HTML tĩnh kể cả nhãn form. 03 sở hữu văn bản động chung, chỉ dẫn tra cứu phê duyệt và thông báo tiến trình. 04–07 sở hữu phần động đặc thù. Dùng lại conv-card, conv-fields, conv-actions, conv-input, primary, muted và details. Không lệ thuộc module chưa có. Không lấy tên dự án hỏi đáp để đại diện đích sửa lỗi. Không thêm bộ định tuyến hay quyền mới. Tên và giá trị có nguồn không tin cậy được kết xuất dưới dạng văn bản.

## Testing Decisions

Kiểm tra Studio trên trình duyệt với máy chủ cục bộ có kiểm soát, cùng kiểm thử kết xuất của từng vé. Mỗi vé 01–07 tự có bằng chứng trước và sau ở 390×844 và 1366×768, thao tác bàn phím, một đường thành công và một lỗi. 08 độc lập dùng bản gốc và biến thể kiểm thử tiếng Việt để kiểm tra bộ chọn, chạy lại sau tích hợp để kiểm tra cả sáu UC. Phân biệt lỗi bộ chọn cũ với sai hành vi. Ưu tiên ghép 08 sớm. Kiểm thử dùng chung do 08 cập nhật, không sửa chéo. Khi tích hợp kiểm tra thiếu quyền, tải lại và đổi luồng. Không dùng kết quả giả lập để kết luận chất lượng LLM.

## Out of Scope

Không đổi /workspace cũ, sửa lỗi nghiệp vụ, thêm API, tự phê duyệt, chuyển đổi framework hay lưu thông tin đăng nhập.

## Further Notes

Các vé đều khởi động độc lập. Mỗi PR ghi lại phần đã kiểm tra và giới hạn còn lại. Không công bố ảnh chứa khóa, đường dẫn máy cá nhân hoặc dữ liệu riêng.

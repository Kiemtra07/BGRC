# Chạy bản local nối thẳng vào bản web

Bản local này không có dữ liệu riêng. Nó mở giao diện trên máy bạn, còn tài khoản và hồ sơ là của bản web (Vercel). Đăng nhập bằng tài khoản thật của bản web.

## Chạy

1. Dựng giao diện một lần: `npx vite build`.
2. Đặt địa chỉ bản web trong `.env`: `REMOTE_URL=https://ten-mien.vercel.app` (chỉ tên miền, không kèm đường dẫn).
3. Chạy `npm run local:online`.
4. Mở địa chỉ in ra (mặc định http://localhost:3100) và đăng nhập.

Máy phải đi qua proxy thì đặt ở trang cài đặt kết nối (mục dưới).

Muốn đổi cổng, đặt `GATEWAY_PORT`. Tắt bằng Ctrl+C.

## Bản portable

Bản portable là một thư mục chạy được trên máy Windows không cài Node. Đóng gói trên máy có mã nguồn:

```
npm run build:portable -- --remote https://ten-mien.vercel.app
```

Kết quả nằm ở `dist-portable/AuditBGS-local`, khoảng 87 MB. Chép cả thư mục sang máy khác hoặc USB rồi nhấp đúp `Chay-AuditBGS.cmd`. Trình duyệt tự mở trang đăng nhập.

| Trong thư mục | Dùng để |
|---|---|
| `Chay-AuditBGS.cmd` | Chạy. Đóng cửa sổ là tắt |
| `cau-hinh.env` | Địa chỉ bản web, cổng và proxy, sửa bằng Notepad |
| `HUONG-DAN.txt` | Hướng dẫn cho người dùng |
| `node.exe`, `gateway.mjs`, `giao-dien` | Chương trình |
| `du-lieu` | Bản lưu đã mã hóa để xem khi mất mạng và `proxy.json` từ trang cài đặt |

Đóng gói lại vào cùng chỗ thì `cau-hinh.env` và `du-lieu` được giữ nguyên. Giao diện trong gói là bản lúc đóng gói, nên khi bản web đổi giao diện hoặc API thì đóng gói lại.

Proxy đặt ở trang cài đặt kết nối (mục dưới). Nếu ghi mật khẩu proxy vào `cau-hinh.env` thì nó nằm nguyên văn trong tệp, nên đừng ghi khi thư mục nằm trên USB dùng chung.

Tệp `.cmd` chép từ máy khác có thể bị Windows SmartScreen hỏi lại trước khi chạy.

## Trang cài đặt kết nối

Mở `http://localhost:3100/_gateway/settings`, hoặc bấm "Cài đặt kết nối" ở màn đăng nhập hay trong menu tài khoản. Cổng tự phục vụ trang này, nên vẫn mở được khi proxy sai và chưa đăng nhập.

| Nút | Tác dụng |
|---|---|
| Thử kết nối | Gọi `/api/v1/health` của bản web bằng cấu hình đang nhập, không lưu |
| Lưu và áp dụng | Ghi cấu hình và dùng ngay, không phải khởi động lại |
| Bỏ cài đặt đã lưu | Xóa tệp đã lưu, quay về các biến trong `.env` hoặc `cau-hinh.env` |

Cấu hình đã lưu được ưu tiên hơn biến môi trường. Tệp nằm ở `data/gateway-proxy.json` khi chạy từ mã nguồn, ở `du-lieu/proxy.json` trong bản portable, đổi bằng `GATEWAY_SETTINGS_FILE`.

Mật khẩu proxy chỉ ghi vào tệp khi chọn "Lưu mật khẩu vào máy này", và tệp không mã hóa. Không chọn thì mật khẩu chỉ giữ trong bộ nhớ, lần chạy sau phải nhập lại. Trang không bao giờ hiện lại mật khẩu đang dùng.

Địa chỉ bản web chỉ hiện để xem. Muốn đổi thì sửa `REMOTE_URL` trong tệp env, vì đổi nhầm địa chỉ này là gửi mật khẩu đăng nhập sang máy khác.

Cấu hình proxy chưa dùng được thì cổng vẫn khởi động, in cảnh báo và mở trang này để sửa.

## Đi ra mạng qua proxy

Cấu hình đặt theo đúng bố cục mục "Network Settings" của Firefox. Trang cài đặt có đủ các ô. Khi đặt bằng biến môi trường thì chọn chế độ bằng `GATEWAY_PROXY_MODE`.

| Chế độ | Giống ô nào của Firefox | Cổng làm gì |
|---|---|---|
| `none` | No proxy | Đi thẳng. |
| `auto` | Auto-detect proxy settings | Tìm tệp PAC tại `http://wpad/wpad.dat` và `http://wpad.<miền của máy>/wpad.dat`. Không thấy thì đi thẳng. |
| `system` (mặc định) | Use system proxy settings | Windows đọc Internet Options (proxy từng giao thức, danh sách ngoại lệ, tệp PAC). Máy khác đọc `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`. |
| `manual` | Manual proxy configuration | Dùng các ô bên dưới. |
| `pac` | Automatic proxy configuration URL | Tải và chạy tệp PAC ở `GATEWAY_PROXY_PAC_URL`. |

Chế độ `manual` có các ô giống Firefox:

| Biến | Ô của Firefox |
|---|---|
| `GATEWAY_PROXY_HTTP` | HTTP Proxy (host:port) |
| `GATEWAY_PROXY_HTTPS` | HTTPS Proxy (ô riêng) |
| `GATEWAY_PROXY_USE_HTTP_FOR_HTTPS` | Also use this proxy for HTTPS, mặc định `true` |
| `GATEWAY_PROXY_SOCKS` | SOCKS Host |
| `GATEWAY_PROXY_SOCKS_VERSION` | SOCKS v4 hoặc v5, mặc định 5 |
| `GATEWAY_PROXY_SOCKS_REMOTE_DNS` | Proxy DNS when using SOCKS, mặc định bật với SOCKS5 |
| `GATEWAY_NO_PROXY` | No proxy for |

Mỗi ô nhận `host`, `host:port` hoặc dạng có giao thức: `http://`, `https://`, `socks4://`, `socks4a://`, `socks5://`, `socks5h://`. Thiếu cổng thì lấy cổng thường dùng (80, 443 hoặc 1080). Đích https dùng ô HTTPS, không có thì dùng ô HTTP, không có nữa thì dùng SOCKS. Đích http dùng ô HTTP rồi tới SOCKS, giống thứ tự của Firefox.

Đăng nhập Basic của proxy HTTP, HTTPS và SOCKS5 điền ở `GATEWAY_PROXY_USER` và `GATEWAY_PROXY_PASSWORD`. SOCKS4 chỉ dùng tên người dùng.

Danh sách `GATEWAY_NO_PROXY` ngăn bằng dấu phẩy hoặc chấm phẩy. Nó nhận tên miền (`congty.vn` khớp cả tên con), mẫu có dấu sao (`172.16.*`), dải CIDR (`10.0.0.0/8`), `host:port` và `<local>` (tên không có dấu chấm). Máy này (localhost, 127.0.0.1) luôn đi thẳng.

Tệp PAC chạy trong môi trường tách riêng, không thấy được Node hay hệ thống tệp. Cổng hiểu các hàm PAC thông dụng (`isPlainHostName`, `dnsDomainIs`, `shExpMatch`, `isInNet`, `dnsResolve`, `myIpAddress`, `weekdayRange`, `timeRange`...) và danh sách tuyến dự phòng như `PROXY a:8080; SOCKS5 b:1080; DIRECT`. Tuyến đầu không nối được thì thử tuyến sau. Tệp được nhớ 30 phút, tải lại lỗi thì dùng bản cũ.

Dòng đầu tiên khi chạy cho biết cổng đang đi ra mạng bằng cách nào. Địa chỉ `http://localhost:3100/_gateway/status` cho cùng thông tin.

Ví dụ qua SOCKS5 có đăng nhập:

```
GATEWAY_PROXY_MODE=manual
GATEWAY_PROXY_SOCKS=socks5://proxy.congty.vn:1080
GATEWAY_PROXY_USER=an
GATEWAY_PROXY_PASSWORD=...
GATEWAY_NO_PROXY=congty.vn, <local>
```

## Mất mạng thì xem được gì

Cổng giữ một bản đã lưu của các màn bạn vừa mở: danh sách "Chờ bạn xử lý", danh sách hồ sơ, từng hồ sơ, hồ sơ khách hàng, báo cáo tóm tắt và thông tin tài khoản. Khi bản web không trả lời (mất mạng, proxy hỏng, máy chủ trả 502, 503 hoặc 504), cổng trả bản đã lưu của lần xem trước và giao diện hiện dòng vàng "Đang xem dữ liệu đã lưu lúc ..." ở dưới thanh trên cùng. Có mạng lại, lần tải kế tiếp hiện dữ liệu thật và dòng vàng tự mất.

Những gì không đệm, và lý do:

| Không đệm | Lý do |
|---|---|
| Tệp bằng chứng | Nội dung lớn và nhạy cảm; xem tệp cần quyền kiểm tra lại lúc mở |
| Màn quản trị, nhật ký kiểm toán | Dữ liệu của người khác, không nên nằm lại trên máy |
| Lỗi nghiệp vụ (404, 403, 409, 422) | Bản web đã trả lời; thay bằng bản cũ là nói dối về quyền và trạng thái |
| Mọi lệnh ghi | Cần có mạng. Nháp giải trình là ngoại lệ, xem mục sau |

Bản đã lưu nằm trong `data/gateway-cache` (đổi bằng `GATEWAY_CACHE_DIR`), mỗi tệp mã hóa AES-256-GCM bằng khóa suy ra từ mã phiên đăng nhập của bạn. Tên tệp không chứa đường dẫn hay mã phiên. Ai chép được thư mục này mà không có phiên đang đăng nhập thì không đọc được gì. Đăng xuất xóa bản của phiên đó. Đăng nhập lại xóa bản của các phiên cũ. Bản quá 8 giờ (bằng hạn của phiên) bị bỏ, tổng dung lượng tối đa 50 MB, mỗi phản hồi tối đa 2 MB. Tắt hẳn bằng `GATEWAY_CACHE=off`.

## Nháp giải trình

Câu giải trình đang gõ trong bảng nhập dữ liệu được lưu lên bản web sau 1,5 giây ngưng gõ, và một lần nữa khi đóng thẻ hoặc ẩn trình duyệt (gửi bằng `fetch` có `keepalive`). Mở bản web hoặc bản local ở máy khác vẫn thấy nháp. Mất mạng thì nháp nằm tạm ở thẻ trình duyệt, tự thử lại mỗi 30 giây và khi có mạng lại. Nháp giữ 90 ngày, tối đa 200 mục mỗi người. Cần chạy migration `0133_user_drafts.sql` trên cơ sở dữ liệu của bản web trước; chưa chạy thì máy chủ trả 503 `DRAFT_STORE_UNAVAILABLE` và giao diện báo "chưa lưu được lên máy chủ".

Chỉ nháp đi theo kiểu "lưu khi đóng". Lệnh đổi trạng thái hồ sơ (nộp, duyệt, trả, bàn giao) đi thẳng lên bản web lúc bấm, vì bản web là nguồn dữ liệu duy nhất và hai người có thể cùng sửa một hồ sơ.

## Khi gặp lỗi

| Thông báo | Nguyên nhân và cách xử lý |
|---|---|
| Không nối được tới proxy | Sai địa chỉ, cổng hoặc loại proxy (HTTP hay SOCKS). |
| Địa chỉ này không trả lời theo giao thức SOCKS | Cổng đó là proxy HTTP. Đổi sang ô HTTP hoặc đúng cổng SOCKS. |
| Proxy yêu cầu tên đăng nhập và mật khẩu | Điền ở trang cài đặt kết nối, hoặc `GATEWAY_PROXY_USER` và `GATEWAY_PROXY_PASSWORD`. |
| Proxy yêu cầu đăng nhập kiểu Windows (NTLM hoặc Kerberos) | Cổng chưa hỗ trợ. Nhờ quản trị mạng cho dùng đăng nhập Basic hoặc mở sẵn địa chỉ bản web. |
| Không tải được tệp PAC | Máy chủ giữ tệp không trả lời. Kiểm tra địa chỉ hoặc chuyển sang `manual`. |
| Chứng chỉ của bản web (hoặc của proxy HTTPS) không được tin cậy | Mạng cơ quan chèn chứng chỉ riêng. Đặt `NODE_EXTRA_CA_CERTS` trỏ tới tệp chứng chỉ gốc của cơ quan rồi chạy lại. |

## Giới hạn hiện tại

- Đăng nhập bằng Google (`AUTH_MODE=oidc`) chưa đi qua cổng được. Google gọi lại thẳng tên miền Vercel nên phiên không về máy này. Bản web đang dùng mật khẩu (Supabase hoặc nội bộ) thì chạy bình thường.
- Proxy đòi đăng nhập NTLM hoặc Kerberos chưa hỗ trợ. Tự dò WPAD mới thử hai địa chỉ `wpad`, chưa đọc tùy chọn 252 của DHCP.
- Mất mạng thì chỉ xem được các màn đã mở trước đó. Màn chưa từng mở trong phiên này vẫn báo lỗi mất kết nối kèm nguyên nhân.
- Thao tác ghi (trừ nháp) cần có mạng. Chưa có hàng đợi cho lệnh đổi trạng thái, và theo thiết kế đã chốt sẽ không có.
- Bản đã lưu chưa mã hóa bằng khóa của hệ điều hành (DPAPI, Keychain). Bảo vệ hiện dựa vào mã phiên đăng nhập. Khóa hệ điều hành thuộc vỏ Tauri (R3).

## An toàn

- Cổng chỉ nghe trên 127.0.0.1, không mở ra mạng nội bộ, vì nó chuyển tiếp phiên đăng nhập của bạn.
- Cổng từ chối tên miền lạ trỏ về máy này và từ chối lời gọi từ trang web khác.
- Chỉ trang cài đặt của cổng được đổi cấu hình proxy. Lệnh từ trang web khác bị trả 403.
- Cookie phiên được trình duyệt giữ ở localhost. Tắt cổng và xóa cookie là hết phiên.

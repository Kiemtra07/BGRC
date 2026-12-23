/**
 * Đóng gói ứng dụng trên máy thành thư mục dist-desktop/AuditBGS:
 *   node node_modules/tsx/dist/cli.mjs desktop/package.mjs --remote https://ten-mien.vercel.app
 *
 * Đóng gói lại thì giữ nguyên cau-hinh.env đang có, vì đó là của người dùng.
 * Cần sẵn Rust và objdump (đi kèm MinGW). Không tải gì từ mạng.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(desktop, '..');
const out = path.join(root, 'dist-desktop', 'AuditBGS');

function fail(message) {
  console.error(`Không đóng gói được: ${message}`);
  process.exit(1);
}

const remoteIndex = process.argv.indexOf('--remote');
let remote = '';
if (remoteIndex >= 0) {
  const value = process.argv[remoteIndex + 1] ?? '';
  if (!URL.canParse(value)) fail('sau --remote cần địa chỉ bản web, ví dụ https://ten-mien.vercel.app.');
  remote = new URL(value).origin;
}

execFileSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'desktop/build-ui.mjs'], { cwd: root, stdio: 'inherit' });
execFileSync('cargo', ['build', '--release', '--offline', '-p', 'auditbgs'], { cwd: desktop, stdio: 'inherit' });

const release = path.join(desktop, 'target', 'release');
const executable = path.join(release, 'auditbgs.exe');
// Máy người dùng không có MinGW, nên tệp chạy không được cần thư viện nào của nó.
const imports = execFileSync('objdump', ['-p', executable], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const foreign = [...imports.matchAll(/DLL Name: (lib\S+\.dll)/gi)].map(match => match[1]);
if (foreign.length > 0) fail(`tệp chạy cần thư viện của MinGW: ${foreign.join(', ')}.`);

mkdirSync(out, { recursive: true });
for (const name of ['auditbgs.exe', 'WebView2Loader.dll']) copyFileSync(path.join(release, name), path.join(out, name));

/** Tệp cho Windows cần xuống dòng kiểu CRLF. */
const write = (name, lines) => writeFileSync(path.join(out, name), `${lines.join('\r\n')}\r\n`, 'utf8');

const configPath = path.join(out, 'cau-hinh.env');
const keptConfig = existsSync(configPath);
if (!keptConfig) {
  write('cau-hinh.env', [
    '# Cấu hình AuditBGS trên máy. Sửa xong thì đóng ứng dụng rồi mở lại.',
    '# Địa chỉ bản web, chỉ tên miền.',
    `REMOTE_URL=${remote}`,
    '',
    '# Proxy nên đặt trong ứng dụng: bấm "Cài đặt kết nối (proxy)" ở màn đăng nhập.',
    '# Cài đặt lưu ở đó được ưu tiên hơn các dòng dưới đây.',
    '#   none   = không dùng proxy',
    '#   auto   = tự dò proxy của mạng',
    '#   system = dùng proxy của Windows (mặc định)',
    '#   manual = tự điền',
    '#   pac    = theo địa chỉ tệp PAC',
    'GATEWAY_PROXY_MODE=system',
    '',
    '# Dùng khi GATEWAY_PROXY_MODE=manual. Bỏ dấu # ở đầu dòng cần điền.',
    '# GATEWAY_PROXY_HTTP=proxy.congty.vn:8080',
    '# GATEWAY_PROXY_HTTPS=',
    '# GATEWAY_PROXY_SOCKS=',
    '# GATEWAY_PROXY_SOCKS_VERSION=5',
    '# GATEWAY_NO_PROXY=localhost, <local>',
    '',
    '# Dùng khi GATEWAY_PROXY_MODE=pac',
    '# GATEWAY_PROXY_PAC_URL=http://wpad.congty.vn/wpad.dat',
    '',
    '# Proxy đòi đăng nhập kiểu Basic. Mật khẩu nằm nguyên văn trong tệp này, ai cầm thư mục đều đọc được.',
    '# GATEWAY_PROXY_USER=',
    '# GATEWAY_PROXY_PASSWORD=',
  ]);
}

write('HUONG-DAN.txt', [
  'AuditBGS chạy trên máy',
  '',
  'Ứng dụng mở giao diện ngay trên máy và dùng tài khoản, hồ sơ của bản web. Không cần cài Node.',
  '',
  '1. Chép cả thư mục này vào máy.',
  '2. Nhấp đúp auditbgs.exe.',
  '3. Đăng nhập bằng tài khoản của bản web. Ứng dụng tải dữ liệu trong phạm vi của bạn về máy.',
  '',
  'Mất mạng vẫn xem, tìm và xử lý được hồ sơ đã tải: nộp, duyệt, trả về, thêm ý sai sót, thêm minh chứng,',
  'đánh dấu sao, theo dõi và tiếp nhận công việc. Tạo, sửa, đổi trạng thái và xóa chuyên đề cũng làm được.',
  'Có mạng lại thì ứng dụng tự gửi lên web theo đúng thứ tự.',
  'Số trên nút màu vàng cạnh nút Đồng bộ là số việc chưa lên web. Bấm vào để xem.',
  'Việc web không nhận thì nằm lại trong danh sách đó kèm lý do. Bấm Bỏ rồi làm lại.',
  'Báo cáo chạy, xem chi tiết và xuất Excel, CSV, HTML được khi mất mạng. Tệp xuất ghi số liệu tính đến lúc nào.',
  'Mỗi lần xuất được ghi vào nhật ký của bản web khi có mạng. Dòng nhật ký này không bỏ được khỏi danh sách chờ.',
  'Mẫu báo cáo mới lưu được khi mất mạng. Sửa, xóa mẫu và tạo bảng điều khiển vẫn cần mạng.',
  'Nhập hồ sơ từ Excel, Word và dữ liệu dán cũng làm được, kể cả lô lớn lưu làm nhiều lần.',
  'Hồ sơ nhập lúc mất mạng chưa thao tác tiếp được cho đến khi đã lên web. Đọc tệp PDF vẫn cần mạng.',
  'Web kiểm lại lô khi nhận, ví dụ dòng trùng với hồ sơ ngoài phạm vi của bạn. Lô bị từ chối nằm trong danh sách chờ.',
  '',
  'Những việc khác vẫn cần mạng, ví dụ xử lý nền lô nhập, tạo kho Drive, bàn giao và quản trị tài khoản.',
  '',
  'Nút Đồng bộ gửi việc đang chờ rồi tải dữ liệu mới nhất. Ứng dụng cũng tự đồng bộ 5 phút một lần.',
  'Đăng nhập khi mất mạng được trong 7 ngày kể từ lần đồng bộ cuối.',
  'Dữ liệu trên máy được mã hóa bằng khóa của tài khoản Windows đang dùng. Đăng xuất là xóa.',
  'Còn việc chưa gửi thì đăng xuất không xóa: đăng nhập lại đúng tài khoản để gửi nốt.',
  'Máy dùng chung: đăng xuất trước khi đưa máy cho người khác.',
  '',
  'Đặt proxy: bấm "Cài đặt kết nối (proxy)" ở màn đăng nhập. Có nút Thử kết nối, lưu là dùng ngay.',
  'Địa chỉ bản web sửa trong cau-hinh.env bằng Notepad.',
  'Máy cần Microsoft Edge WebView2 Runtime. Windows 11 đã có sẵn.',
  '',
  'Tệp WebView2Loader.dll phải nằm cạnh auditbgs.exe.',
]);

const size = ['auditbgs.exe', 'WebView2Loader.dll'].reduce((total, name) => total + statSync(path.join(out, name)).size, 0);
console.log(`Đã đóng gói vào ${out} (${(size / 1024 / 1024).toFixed(1)} MB)`);
if (keptConfig) console.log('Giữ nguyên cau-hinh.env đang có.');
else if (!remote) console.log('Chưa có địa chỉ bản web: điền REMOTE_URL trong cau-hinh.env trước khi chạy.');

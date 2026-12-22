/**
 * Trang cài đặt kết nối của bản local, bố cục theo hộp thoại "Connection Settings" của Firefox.
 * Để dạng chuỗi trong mã để bản portable gói chung vào một tệp. Script nằm riêng vì chính sách
 * nội dung không cho script viết thẳng trong trang.
 */
export const SETTINGS_PAGE = `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cài đặt kết nối - AuditBGS local</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: #f2f7f7; color: #0f172a; font: 15px/1.5 system-ui, "Segoe UI", sans-serif; }
  main { max-width: 640px; margin: 0 auto; padding: 24px 16px 48px; }
  header { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; }
  h1 { margin: 0 0 12px; font-size: 22px; }
  a { color: #005b58; font-weight: 600; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 0 0 16px; }
  dt { color: #475569; }
  dd { margin: 0; overflow-wrap: anywhere; font-weight: 600; }
  form { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px; }
  fieldset { border: 0; margin: 0 0 16px; padding: 0; min-width: 0; }
  legend { font-weight: 700; margin-bottom: 8px; padding: 0; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .choice { display: flex; align-items: flex-start; gap: 8px; padding: 4px 0; }
  .choice input { margin-top: 4px; }
  .nested { margin: 0 0 8px 24px; }
  .row { display: grid; grid-template-columns: 130px minmax(0, 1fr); align-items: center; gap: 8px; margin-bottom: 8px; }
  .row.with-port { grid-template-columns: 130px minmax(0, 1fr) max-content 80px; }
  input[type=text], input[type=password], input[type=url], textarea {
    width: 100%; min-height: 36px; padding: 6px 10px; border: 1px solid #64748b; border-radius: 8px; font: inherit; background: #fff; color: inherit;
  }
  input:disabled, textarea:disabled { background: #e2e8f0; color: #475569; border-color: #cbd5e1; }
  :focus-visible { outline: 3px solid #339b99; outline-offset: 2px; }
  .hint { margin: 4px 0 0; color: #475569; font-size: 13px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
  button { min-height: 40px; padding: 8px 16px; border-radius: 8px; border: 1px solid #64748b; background: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button.primary { background: #006b68; border-color: #006b68; color: #fff; }
  button:disabled { opacity: .6; cursor: wait; }
  #result { margin: 12px 0 0; font-weight: 600; overflow-wrap: anywhere; }
  #result.ok { color: #005b58; }
  #result.bad { color: #b91c1c; }
  @media (max-width: 520px) {
    .row, .row.with-port { grid-template-columns: minmax(0, 1fr); }
    .nested { margin-left: 8px; }
  }
</style>
</head>
<body>
<main>
  <header>
    <h1>Cài đặt kết nối</h1>
    <a href="/">Mở ứng dụng</a>
  </header>
  <dl>
    <dt>Bản web</dt><dd id="remote">đang đọc...</dd>
    <dt>Đang đi ra mạng</dt><dd id="network">đang đọc...</dd>
  </dl>
  <form id="form" novalidate autocomplete="off">
    <fieldset>
      <legend>Cấu hình proxy truy cập Internet</legend>
      <label class="choice"><input type="radio" name="mode" value="none"> Không dùng proxy</label>
      <label class="choice"><input type="radio" name="mode" value="auto"> Tự dò cài đặt proxy cho mạng này (WPAD)</label>
      <label class="choice"><input type="radio" name="mode" value="system"> Dùng cài đặt proxy của hệ thống</label>
      <label class="choice"><input type="radio" name="mode" value="manual"> Cấu hình proxy thủ công</label>
      <fieldset class="nested" id="manual">
        <legend class="sr">Địa chỉ proxy thủ công</legend>
        <div class="row with-port">
          <label for="http-host">Proxy HTTP</label><input type="text" id="http-host" spellcheck="false">
          <label for="http-port">Cổng</label><input type="text" id="http-port" inputmode="numeric" maxlength="5">
        </div>
        <label class="choice"><input type="checkbox" id="use-http-for-https"> Dùng proxy này cho cả HTTPS</label>
        <div class="row with-port">
          <label for="https-host">Proxy HTTPS</label><input type="text" id="https-host" spellcheck="false">
          <label for="https-port">Cổng</label><input type="text" id="https-port" inputmode="numeric" maxlength="5">
        </div>
        <div class="row with-port">
          <label for="socks-host">Máy chủ SOCKS</label><input type="text" id="socks-host" spellcheck="false">
          <label for="socks-port">Cổng</label><input type="text" id="socks-port" inputmode="numeric" maxlength="5">
        </div>
        <label class="choice"><input type="radio" name="socks" value="4"> SOCKS v4</label>
        <label class="choice"><input type="radio" name="socks" value="5"> SOCKS v5</label>
        <label class="choice"><input type="checkbox" id="socks-dns"> Phân giải tên máy qua proxy khi dùng SOCKS v5</label>
      </fieldset>
      <label class="choice"><input type="radio" name="mode" value="pac"> Địa chỉ cấu hình proxy tự động (PAC)</label>
      <div class="nested">
        <label class="sr" for="pac-url">Địa chỉ tệp PAC</label>
        <input type="url" id="pac-url" placeholder="http://wpad.congty.vn/proxy.pac">
      </div>
    </fieldset>

    <fieldset>
      <legend><label for="no-proxy">Không dùng proxy cho</label></legend>
      <textarea id="no-proxy" rows="2" spellcheck="false"></textarea>
      <p class="hint">Ví dụ: .congty.vn, 192.168.1.0/24. Kết nối tới máy này luôn đi thẳng.</p>
    </fieldset>

    <fieldset>
      <legend>Đăng nhập proxy (nếu proxy yêu cầu)</legend>
      <div class="row"><label for="username">Tên đăng nhập</label><input type="text" id="username" autocomplete="off" spellcheck="false"></div>
      <div class="row"><label for="password">Mật khẩu</label><input type="password" id="password" autocomplete="new-password"></div>
      <label class="choice"><input type="checkbox" id="remember"> Lưu mật khẩu vào máy này (tệp không mã hóa)</label>
      <label class="choice" id="clear-row" hidden><input type="checkbox" id="clear"> Xóa mật khẩu đang dùng</label>
      <p class="hint">Chỉ hỗ trợ đăng nhập Basic. Proxy đòi NTLM hoặc Kerberos chưa dùng được.</p>
    </fieldset>

    <div class="actions">
      <button type="submit" class="primary">Lưu và áp dụng</button>
      <button type="button" id="test">Thử kết nối</button>
      <button type="button" id="reset" hidden>Bỏ cài đặt đã lưu</button>
    </div>
    <p id="result" role="status" aria-live="polite"></p>
  </form>
</main>
<script src="/_gateway/settings.js"></script>
</body>
</html>
`;

export const SETTINGS_SCRIPT = String.raw`'use strict';
(function () {
  var form = document.getElementById('form');
  var result = document.getElementById('result');
  var byId = function (id) { return document.getElementById(id); };
  var SERVERS = ['http', 'https', 'socks'];

  function say(message, good) {
    result.textContent = message;
    result.className = good === undefined ? '' : good ? 'ok' : 'bad';
  }

  function radio(name) {
    var picked = form.querySelector('input[name="' + name + '"]:checked');
    return picked ? picked.value : '';
  }

  function choose(name, value) {
    form.querySelectorAll('input[name="' + name + '"]').forEach(function (input) { input.checked = input.value === String(value); });
  }

  // "http://may:8080" tách thành ["http://may", "8080"]; không có cổng thì ô cổng để trống.
  function splitAddress(text) {
    var match = /^(.*?)(?::(\d{1,5}))?\/?$/.exec(text || '');
    return match ? [match[1], match[2] || ''] : [text || '', ''];
  }

  function joinAddress(name) {
    var host = byId(name + '-host').value.trim();
    var port = byId(name + '-port').value.trim();
    return host && port ? host + ':' + port : host;
  }

  function sync() {
    var mode = radio('mode');
    var shared = byId('use-http-for-https').checked;
    byId('manual').disabled = mode !== 'manual';
    byId('https-host').disabled = byId('https-port').disabled = shared;
    byId('pac-url').disabled = mode !== 'pac';
  }

  function collect() {
    var body = {
      mode: radio('mode'),
      socksVersion: radio('socks') === '4' ? 4 : 5,
      socksRemoteDns: byId('socks-dns').checked,
      useHttpForHttps: byId('use-http-for-https').checked,
      pacUrl: byId('pac-url').value.trim(),
      noProxy: byId('no-proxy').value.trim(),
      username: byId('username').value.trim(),
      password: byId('password').value,
      rememberPassword: byId('remember').checked,
      clearPassword: byId('clear').checked
    };
    SERVERS.forEach(function (name) { body[name] = joinAddress(name); });
    // Ô HTTPS đang tắt vì dùng chung proxy HTTP thì không gửi giá trị cũ.
    if (body.useHttpForHttps) body.https = '';
    return body;
  }

  function show(view) {
    var s = view.settings;
    byId('remote').textContent = view.remote;
    byId('network').textContent = view.network;
    choose('mode', s.mode);
    choose('socks', s.socksVersion || 5);
    SERVERS.forEach(function (name) {
      var parts = splitAddress(s[name]);
      byId(name + '-host').value = parts[0];
      byId(name + '-port').value = parts[1];
    });
    byId('use-http-for-https').checked = s.useHttpForHttps !== false && !s.https;
    byId('socks-dns').checked = s.socksRemoteDns !== false;
    byId('pac-url').value = s.pacUrl || '';
    byId('no-proxy').value = s.noProxy || '';
    byId('username').value = s.username || '';
    byId('password').value = '';
    byId('password').placeholder = view.hasPassword ? 'Đang có mật khẩu, để trống để giữ' : '';
    byId('remember').checked = view.rememberPassword;
    byId('clear').checked = false;
    byId('clear-row').hidden = !view.hasPassword;
    byId('reset').hidden = !view.saved;
    sync();
  }

  function busy(on) {
    form.querySelectorAll('button').forEach(function (button) { button.disabled = on; });
  }

  function send(path, method, body) {
    var options = { method: method, headers: {}, cache: 'no-store' };
    if (body) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(path, options).then(function (response) {
      return response.json().then(function (data) {
        if (!response.ok) throw new Error(data.detail || 'Lỗi ' + response.status);
        return data;
      });
    });
  }

  function run(work) {
    busy(true);
    work()
      .catch(function (error) {
        say(error instanceof TypeError ? 'Không gọi được cổng nội bộ. Cửa sổ chạy AuditBGS còn mở không?' : error.message, false);
      })
      .then(function () { busy(false); });
  }

  form.addEventListener('change', sync);

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    say('Đang lưu...');
    run(function () {
      return send('/_gateway/api/proxy', 'PUT', collect()).then(function (view) {
        show(view);
        say('Đã lưu và áp dụng.', true);
      });
    });
  });

  byId('test').addEventListener('click', function () {
    say('Đang thử kết nối...');
    run(function () {
      return send('/_gateway/api/proxy/test', 'POST', collect()).then(function (outcome) {
        if (outcome.ok) say('Nối được bản web, ' + outcome.network + ', ' + outcome.ms + ' ms. Chưa lưu.', true);
        else say(outcome.message || 'Bản web trả HTTP ' + outcome.status + '.', false);
      });
    });
  });

  byId('reset').addEventListener('click', function () {
    say('Đang bỏ cài đặt đã lưu...');
    run(function () {
      return send('/_gateway/api/proxy', 'DELETE').then(function (view) {
        show(view);
        say('Đã quay về cấu hình trong tệp env.', true);
      });
    });
  });

  run(function () { return send('/_gateway/api/proxy', 'GET').then(show); });
})();
`;

/**
 * Bộ kiểm truy cập chạy thẳng trong trang, không cần gói ngoài.
 * Dùng với page.evaluate(collectA11yViolations): hàm phải tự chứa, không tham chiếu biến bên ngoài.
 *
 * Đây là tập con các luật của axe-core, đặt tên theo luật axe tương ứng để dễ đối chiếu sau này:
 * html-lang, document-title, meta-viewport, landmark-one-main, page-has-heading-one, heading-order,
 * empty-heading, image-alt, svg-img-alt, button-name, link-name, label, aria-valid-attr-value,
 * duplicate-id-aria, aria-roles, aria-hidden-focus, tabindex, aria-dialog-name, color-contrast,
 * nested-interactive, list, listitem, scrollable-region-focusable.
 * Không thay thế axe: không đọc tên truy cập theo đủ thuật toán W3C và không xét ảnh nền.
 */
export function collectA11yViolations() {
  const violations = [];

  const describe = el => {
    const tag = el.localName;
    const id = el.id ? `#${el.id}` : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
      : '';
    const label = (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return `${tag}${id}${cls}${label ? ` "${label}"` : ''}`;
  };
  const add = (rule, impact, el, detail = '') => violations.push({ rule, impact, target: describe(el), detail });

  const isShown = el => {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isHiddenFromReaders = el => Boolean(el.closest('[aria-hidden="true"], [inert]'));
  const isReadable = el => isShown(el) && !isHiddenFromReaders(el);

  // Văn bản của một nút theo cách đọc: bỏ phần ẩn, lấy aria-label con, alt của ảnh, title của svg.
  const textOf = root => {
    let out = '';
    const walk = node => {
      if (node.nodeType === 3) { out += node.nodeValue; return; }
      if (node.nodeType !== 1) return;
      if (node.getAttribute('aria-hidden') === 'true') return;
      const style = getComputedStyle(node);
      if (style.display === 'none') return;
      const aria = node !== root ? node.getAttribute('aria-label') : null;
      if (aria) { out += ` ${aria} `; return; }
      if (node.localName === 'img') { out += node.getAttribute('alt') || ''; return; }
      if (node.localName === 'svg') {
        const title = node.querySelector(':scope > title');
        if (title) out += ` ${title.textContent} `;
        return;
      }
      for (const child of node.childNodes) walk(child);
    };
    walk(root);
    return out.replace(/\s+/g, ' ').trim();
  };
  // Tên hộp thoại chỉ đến từ aria-labelledby, aria-label hoặc title, không lấy từ nội dung bên trong.
  const nameOf = (el, { fromContent = true } = {}) => {
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const text = by.split(/\s+/).map(id => document.getElementById(id)).filter(Boolean).map(textOf).join(' ').trim();
      if (text) return text;
    }
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    if (el.labels && el.labels.length) {
      const text = [...el.labels].map(textOf).join(' ').trim();
      if (text) return text;
    }
    if (el.localName === 'input' && ['button', 'submit', 'reset'].includes(el.type)) return el.value || '';
    if (el.localName === 'input' && el.type === 'image') return el.getAttribute('alt') || '';
    const content = !fromContent || ['input', 'select', 'textarea'].includes(el.localName) ? '' : textOf(el);
    if (content) return content;
    const title = (el.getAttribute('title') || '').trim();
    if (title) return title;
    return (el.getAttribute('placeholder') || '').trim();
  };

  // Trang
  if (!document.documentElement.getAttribute('lang')) add('html-lang', 'serious', document.documentElement, 'Thiếu thuộc tính lang');
  if (!document.title.trim()) add('document-title', 'serious', document.documentElement, 'Trang không có <title>');
  const viewport = document.querySelector('meta[name="viewport"]')?.getAttribute('content') ?? '';
  const maxScale = /maximum-scale\s*=\s*([\d.]+)/.exec(viewport);
  if (/user-scalable\s*=\s*(no|0)/.test(viewport) || (maxScale && Number(maxScale[1]) < 5)) {
    add('meta-viewport', 'critical', document.documentElement, `Chặn phóng to: ${viewport}`);
  }
  if (![...document.querySelectorAll('main, [role="main"]')].some(isReadable)) {
    add('landmark-one-main', 'moderate', document.body, 'Không có vùng main');
  }
  const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].filter(isReadable);
  const levelOf = el => (/^h[1-6]$/.test(el.localName) ? Number(el.localName[1]) : Number(el.getAttribute('aria-level')) || 2);
  if (!headings.some(el => levelOf(el) === 1)) add('page-has-heading-one', 'moderate', document.body, 'Không có tiêu đề h1');
  let previousLevel = 0;
  for (const heading of headings) {
    const level = levelOf(heading);
    if (previousLevel && level > previousLevel + 1) add('heading-order', 'moderate', heading, `Nhảy từ h${previousLevel} sang h${level}`);
    if (!textOf(heading)) add('empty-heading', 'minor', heading, 'Tiêu đề rỗng');
    previousLevel = level;
  }

  // Tên truy cập
  for (const img of document.querySelectorAll('img')) {
    if (!isReadable(img)) continue;
    const role = img.getAttribute('role');
    if (img.hasAttribute('alt') || role === 'presentation' || role === 'none' || img.getAttribute('aria-label')) continue;
    add('image-alt', 'critical', img, 'Ảnh không có alt');
  }
  for (const svg of document.querySelectorAll('svg[role="img"]')) {
    if (isReadable(svg) && !nameOf(svg) && !svg.querySelector(':scope > title')) add('svg-img-alt', 'serious', svg, 'svg role=img không có tên');
  }
  for (const el of document.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]')) {
    if (isReadable(el) && !nameOf(el)) add('button-name', 'critical', el, 'Nút không có tên đọc được');
  }
  for (const el of document.querySelectorAll('a[href], [role="link"]')) {
    if (isReadable(el) && !nameOf(el)) add('link-name', 'serious', el, 'Liên kết không có tên đọc được');
  }
  for (const el of document.querySelectorAll('input, select, textarea')) {
    if (el.localName === 'input' && ['hidden', 'button', 'submit', 'reset', 'image'].includes(el.type)) continue;
    if (isReadable(el) && !nameOf(el)) add('label', 'critical', el, 'Ô nhập không có nhãn');
  }
  for (const el of document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')) {
    if (isShown(el) && !nameOf(el, { fromContent: false })) add('aria-dialog-name', 'serious', el, 'Hộp thoại không có tên');
  }

  // ARIA
  const validRoles = new Set(['alert', 'alertdialog', 'application', 'article', 'banner', 'button', 'cell', 'checkbox', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'dialog', 'directory', 'document', 'feed', 'figure', 'form', 'grid', 'gridcell', 'group', 'heading', 'img', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'none', 'note', 'option', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem']);
  for (const el of document.querySelectorAll('[role]')) {
    for (const role of (el.getAttribute('role') || '').split(/\s+/).filter(Boolean)) {
      if (!validRoles.has(role)) add('aria-roles', 'critical', el, `Role không hợp lệ: ${role}`);
    }
  }
  for (const attr of ['aria-labelledby', 'aria-describedby', 'aria-owns', 'aria-activedescendant']) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      for (const id of (el.getAttribute(attr) || '').split(/\s+/).filter(Boolean)) {
        if (!document.getElementById(id)) add('aria-valid-attr-value', 'critical', el, `${attr} trỏ tới #${id} không tồn tại`);
      }
    }
  }
  for (const el of document.querySelectorAll('[aria-controls]')) {
    if (el.getAttribute('aria-expanded') === 'false' || el.hasAttribute('aria-haspopup')) continue;
    for (const id of (el.getAttribute('aria-controls') || '').split(/\s+/).filter(Boolean)) {
      if (!document.getElementById(id)) add('aria-valid-attr-value', 'critical', el, `aria-controls trỏ tới #${id} không tồn tại`);
    }
  }
  const idCounts = new Map();
  for (const el of document.querySelectorAll('[id]')) idCounts.set(el.id, (idCounts.get(el.id) || 0) + 1);
  for (const [id, count] of idCounts) {
    if (count < 2) continue;
    const referenced = document.querySelector(`[aria-labelledby~="${CSS.escape(id)}"], [aria-describedby~="${CSS.escape(id)}"], [aria-controls~="${CSS.escape(id)}"], label[for="${CSS.escape(id)}"]`);
    if (referenced) add('duplicate-id-aria', 'critical', document.getElementById(id), `id "${id}" xuất hiện ${count} lần và được tham chiếu`);
  }

  const focusableSelector = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';
  const isFocusable = el => {
    if (el.disabled || el.getAttribute('tabindex') === '-1') return false;
    return el.matches(focusableSelector);
  };
  for (const hidden of document.querySelectorAll('[aria-hidden="true"]')) {
    for (const el of [hidden, ...hidden.querySelectorAll(focusableSelector)]) {
      if (isFocusable(el) && isShown(el) && !(el.localName === 'input' && el.type === 'hidden')) add('aria-hidden-focus', 'serious', el, 'Phần tử nhận Tab nằm trong vùng aria-hidden');
    }
  }
  for (const el of document.querySelectorAll('[tabindex]')) {
    if (Number(el.getAttribute('tabindex')) > 0) add('tabindex', 'serious', el, 'tabindex lớn hơn 0 làm đảo thứ tự Tab');
  }
  for (const el of document.querySelectorAll('button, a[href], [role="button"], [role="link"]')) {
    if (!isReadable(el)) continue;
    const inner = el.querySelector('button, a[href], input, select, textarea, [role="button"], [role="link"]');
    if (inner) add('nested-interactive', 'serious', el, `Chứa phần tử tương tác khác: ${describe(inner)}`);
  }

  // Danh sách
  for (const list of document.querySelectorAll('ul, ol')) {
    if (!isReadable(list) || list.getAttribute('role')) continue;
    const bad = [...list.children].find(child => !['li', 'script', 'template'].includes(child.localName) && !child.getAttribute('role'));
    if (bad) add('list', 'serious', list, `Con trực tiếp không phải li: ${bad.localName}`);
  }
  for (const item of document.querySelectorAll('li')) {
    if (isReadable(item) && !item.getAttribute('role') && !item.parentElement?.matches('ul, ol, menu, [role="list"], [role="menu"], [role="listbox"], [role="tablist"], [role="group"]')) {
      add('listitem', 'serious', item, 'li nằm ngoài ul/ol');
    }
  }

  // Vùng cuộn phải focus được bằng bàn phím
  for (const el of document.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    if (!/(auto|scroll)/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) continue;
    if (!isReadable(el) || el.clientHeight === 0) continue;
    if (el === document.body || el === document.documentElement) continue;
    if (el.hasAttribute('tabindex') || el.querySelector(focusableSelector)) continue;
    add('scrollable-region-focusable', 'moderate', el, 'Vùng cuộn không có phần tử nhận Tab và không có tabindex');
  }

  // Tương phản chữ (chỉ khi tìm được nền đặc; bỏ qua ảnh nền và gradient)
  const parse = text => {
    const match = /^rgba?\(([^)]+)\)$/.exec(text.trim());
    if (!match) return null;
    const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some(Number.isNaN)) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const over = (top, bottom) => {
    const a = top.a + bottom.a * (1 - top.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    const mix = (t, b) => (t * top.a + b * bottom.a * (1 - top.a)) / a;
    return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
  };
  const luminance = ({ r, g, b }) => {
    const lin = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const backgroundOf = el => {
    const layers = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none') return null;
      const color = parse(style.backgroundColor);
      if (!color) return null;
      if (color.a > 0) layers.push(color);
      if (color.a >= 1) break;
      node = node.parentElement;
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  };
  const seenContrast = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (['script', 'style', 'option', 'svg', 'path'].includes(el.localName)) continue;
    const hasText = [...el.childNodes].some(node => node.nodeType === 3 && node.nodeValue.trim());
    if (!hasText || !isShown(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    if (el.closest(':disabled, [aria-disabled="true"]')) continue;
    const style = getComputedStyle(el);
    const fg = parse(style.color);
    const bg = backgroundOf(el);
    if (!fg || !bg) continue;
    let opacity = 1;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    const text = over({ ...fg, a: fg.a * opacity }, bg);
    const l1 = luminance(text);
    const l2 = luminance(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 700;
    const needed = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (ratio + 0.005 >= needed) continue;
    const key = `${describe(el)}|${style.color}|${style.backgroundColor}`;
    if (seenContrast.has(key)) continue;
    seenContrast.add(key);
    add('color-contrast', 'serious', el, `Tỷ lệ ${ratio.toFixed(2)}, cần ${needed} (${style.color} trên nền ${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)}, cỡ ${size}px)`);
  }

  return violations;
}

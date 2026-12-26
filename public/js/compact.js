/**
 * Ham dung chung cho cac man hinh da duoc thu gon (v4.25): chia tab con + phan trang bang.
 * CSP cua app chan style noi tuyen (xem src/app.js#styleSrc) nen moi thu an/hien deu qua class.
 */

/**
 * Bien 1 thanh `.tabs` thanh bo tab con. Nut: <button class="tab-btn" data-tab="khoa">; noi dung:
 * phan tu bat ky trong `scope` co data-panel="khoa" (hoac nhieu khoa cach nhau boi dau cach neu
 * khoi do dung chung cho nhieu tab, vd khung form cua "Ket noi API").
 * Chi an/hien - KHONG xoa du lieu dang nhap do trong form cua tab khac.
 */
function createTabs(bar, scope = document) {
  const buttons = Array.from(bar.querySelectorAll('.tab-btn'));
  const panels = Array.from(scope.querySelectorAll('[data-panel]'));

  function show(key) {
    buttons.forEach((b) => {
      const active = b.dataset.tab === key;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
      // Dien thoai: thanh tab cuon ngang, keo tab dang chon vao vung nhin thay. Chi cuon trong
      // thanh tab (khong dung scrollIntoView vi se cuon ca trang).
      if (active && bar.scrollWidth > bar.clientWidth) bar.scrollLeft = b.offsetLeft - bar.offsetLeft - 16;
    });
    panels.forEach((p) => p.classList.toggle('hidden', !p.dataset.panel.split(' ').includes(key)));
  }

  /** So luong canh ten tab, vd "Chi tiet giao dich (140)". null = an di (chua co du lieu/loi). */
  function setCount(key, count) {
    const btn = buttons.find((b) => b.dataset.tab === key);
    if (!btn) return;
    let badge = btn.querySelector('.tab-count');
    if (count === null || count === undefined) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'tab-count';
      btn.append(badge);
    }
    badge.textContent = Number(count).toLocaleString('vi-VN');
  }

  buttons.forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  const initial = buttons.find((b) => b.classList.contains('active')) || buttons[0];
  show(initial.dataset.tab);
  return { show, setCount };
}

/**
 * Phan trang tren cac dong DA ve san trong <tbody> - khong goi lai server, khong doi du lieu (Xuat
 * Excel van lay du tu server). Goi refresh() sau moi lan ve lai bang; { reset: true } = ve trang 1.
 * options.search = placeholder o tim nhanh trong danh sach (chi hien khi danh sach dai hon 1 trang).
 */
function createPager(tbody, { pageSize = 10, search = '' } = {}) {
  const wrap = tbody.closest('.table-wrap');
  let size = pageSize;
  let page = 1;
  let searchInput = null;

  const bar = document.createElement('div');
  bar.className = 'pager hidden';
  wrap.after(bar);

  if (search) {
    searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'list-search hidden';
    searchInput.placeholder = search;
    searchInput.setAttribute('aria-label', search);
    searchInput.addEventListener('input', () => { page = 1; draw(); });
    wrap.before(searchInput);
  }

  // Dong thong bao ("Dang tai...", "Khong co du lieu"...) luon la 1 o duy nhat co colspan.
  const dataRows = () => Array.from(tbody.rows).filter((r) => !(r.cells.length === 1 && r.cells[0].colSpan > 1));
  const rowText = (row) =>
    `${row.textContent} ${Array.from(row.querySelectorAll('input')).map((i) => i.value).join(' ')}`.toLowerCase();

  function draw() {
    const rows = dataRows();
    const keyword = searchInput ? searchInput.value.trim().toLowerCase() : '';
    if (searchInput) searchInput.classList.toggle('hidden', rows.length <= pageSize && !keyword);
    const matched = keyword ? rows.filter((r) => rowText(r).includes(keyword)) : rows;
    const pages = Math.max(1, Math.ceil(matched.length / size));
    page = Math.min(Math.max(1, page), pages);
    const from = (page - 1) * size;
    const visible = new Set(matched.slice(from, from + size));
    rows.forEach((r) => r.classList.toggle('hidden', !visible.has(r)));

    // Van hien khi da chon co trang lon hon (vd 100) de con quay lai co trang nho duoc.
    const show = matched.length > pageSize || (keyword && rows.length > 0);
    bar.classList.toggle('hidden', !show);
    if (!show) return;
    bar.innerHTML = `
      <span>${matched.length ? `${(from + 1).toLocaleString('vi-VN')}–${Math.min(from + size, matched.length).toLocaleString('vi-VN')} trong ${matched.length.toLocaleString('vi-VN')} dòng` : 'Không tìm thấy dòng nào khớp'}</span>
      <div class="pager-controls">
        <select class="pager-size" aria-label="Số dòng mỗi trang">
          ${[pageSize, 50, 100].map((n) => `<option value="${n}" ${n === size ? 'selected' : ''}>${n} dòng/trang</option>`).join('')}
        </select>
        ${pages > 1 ? `
        <button type="button" class="btn-secondary" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>‹ Trước</button>
        ${pageNumbers(page, pages).map((n) => (n
          ? `<button type="button" class="btn-secondary ${n === page ? 'active' : ''}" data-page="${n}" ${n === page ? 'aria-current="page"' : ''}>${n}</button>`
          : '<span>…</span>')).join('')}
        <button type="button" class="btn-secondary" data-page="${page + 1}" ${page === pages ? 'disabled' : ''}>Sau ›</button>` : ''}
      </div>`;
  }

  bar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-page]');
    if (!btn) return;
    page = Number(btn.dataset.page);
    draw();
    // Bang ngan/dai khac nhau giua cac trang: neu dau bang da troi khoi man hinh (hay gap tren dien
    // thoai) thi keo ve dau bang de doc tiep tu dong dau.
    if (wrap.getBoundingClientRect().top < 0) wrap.scrollIntoView({ block: 'start' });
  });
  bar.addEventListener('change', (e) => {
    if (!e.target.classList.contains('pager-size')) return;
    size = Number(e.target.value);
    page = 1;
    draw();
  });

  return {
    refresh({ reset = false } = {}) {
      if (reset) page = 1;
      draw();
    },
  };
}

/** Vd trang 6/20 -> [1, 0, 5, 6, 7, 0, 20] (0 = dau "..."). */
function pageNumbers(page, pages) {
  const shown = [1, page - 1, page, page + 1, pages].filter((n, i, all) => n >= 1 && n <= pages && all.indexOf(n) === i);
  const result = [];
  shown.forEach((n, i) => {
    if (i && n - shown[i - 1] > 1) result.push(0);
    result.push(n);
  });
  return result;
}

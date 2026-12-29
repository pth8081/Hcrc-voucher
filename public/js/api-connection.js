requireAuth();
renderTopbar('connection');

let currentId = null; // null = dang tao ket noi moi
let defaults = null;

const el = (id) => document.getElementById(id);
const tabs = createTabs(document.querySelector('.tabs'));
const notAdminNotice = document.getElementById('notAdminNotice');
const connectionCard = document.getElementById('connectionCard');

init();

async function init() {
  el('f_authType').addEventListener('change', updateAuthFieldsVisibility);
  el('f_filterModeExclude').addEventListener('change', updatePrefixFilterModeVisibility);
  el('f_filterModeInclude').addEventListener('change', updatePrefixFilterModeVisibility);
  el('f_checkParamMode').addEventListener('change', updateCheckParamNameVisibility);
  el('f_redeemParamMode').addEventListener('change', updateRedeemParamNameVisibility);
  el('addCheckMapRow').addEventListener('click', () => addMapRow('checkStatusMapRows'));
  el('addRedeemMapRow').addEventListener('click', () => addMapRow('redeemStatusMapRows'));
  el('f_customCaCertFile').addEventListener('change', handleCaCertFileUpload);
  el('newBtn').addEventListener('click', () => { resetForm(); tabs.show('info'); });
  el('resetBtn').addEventListener('click', () => resetForm());
  el('saveBtn').addEventListener('click', () => save(false));
  el('saveActivateBtn').addEventListener('click', () => save(true));
  el('testCheckBtn').addEventListener('click', testCheck);
  el('testRedeemBtn').addEventListener('click', testRedeem);
  el('confirmRedeemCheck').addEventListener('change', (e) => {
    el('testRedeemBtn').disabled = !e.target.checked;
  });
  // Nguoi dung phan anh: khong ro khi bam "Test kiem tra" la dang goi sang he thong nao (Fuji
  // hay HCRC) - vi nut test o CUOI form, rat xa dong tieu de "Sua ket noi: ..." o DAU form. Them
  // 1 dai bang luon hien ro TEN + BASE URL dang duoc dung de test, cap nhat ngay khi go lai
  // Ten/Base URL (test luon dung dung du lieu TREN FORM tai thoi diem bam, bat ke da luu hay
  // chua - xem testCheck()/testRedeem() ben duoi) - khong de nguoi dung phai cuon len doi chieu.
  el('f_name').addEventListener('input', updateTestConnectionBanner);
  el('f_baseUrl').addEventListener('input', updateTestConnectionBanner);

  try {
    defaults = await apiFetch('/api-connections/defaults');
  } catch (err) {
    notAdminNotice.classList.remove('hidden');
    connectionCard.classList.add('hidden');
    return;
  }

  await loadList();
  resetForm();
}

async function loadList() {
  try {
    const list = await apiFetch('/api-connections');
    const wrap = el('connList');
    if (!list.length) {
      wrap.innerHTML = '<p class="text-muted">Chưa có kết nối nào, bấm "+ Tạo kết nối mới" để bắt đầu.</p>';
      return;
    }
    wrap.innerHTML = list
      .map(
        (c) => `
        <div class="conn-row${c.isLocked ? ' conn-row-locked' : ''}">
          <div>
            <strong>${escapeHtml(c.name)}</strong>${c.isActive ? '<span class="badge-active">ĐANG KÍCH HOẠT</span>' : ''}${c.isLocked ? '<span class="badge-locked">ĐÃ KHÓA</span>' : ''}
            <div class="conn-row-url">${escapeHtml(c.baseUrl)}</div>
            ${
              c.codePrefixFilterMode === 'INCLUDE' && c.allowedCodePrefixes && c.allowedCodePrefixes.length
                ? `<div class="conn-row-url">Chỉ chấp nhận tiền tố: ${c.allowedCodePrefixes.map((p) => `<code>${escapeHtml(p)}</code>`).join(', ')}</div>`
                : ''
            }
            ${
              c.codePrefixFilterMode !== 'INCLUDE' && c.excludedCodePrefixes && c.excludedCodePrefixes.length
                ? `<div class="conn-row-url">Loại trừ tiền tố: ${c.excludedCodePrefixes.map((p) => `<code>${escapeHtml(p)}</code>`).join(', ')}</div>`
                : ''
            }
          </div>
          <div class="flex gap-8 items-center">
            <label class="conn-toggle" title="${c.isLocked ? 'Đang tắt - bấm để bật lại (cho phép dùng)' : 'Đang bật - bấm để tắt (vô hiệu hóa)'}">
              <input type="checkbox" data-toggle="${c.id}" ${c.isLocked ? '' : 'checked'} />
              <span class="conn-toggle-track"></span>
              <span class="conn-toggle-text">${c.isLocked ? 'Tắt' : 'Bật'}</span>
            </label>
            <button class="btn-secondary" data-edit="${c.id}">Sửa</button>
            ${!c.isActive && !c.isLocked ? `<button class="btn-secondary" data-activate="${c.id}">Kích hoạt</button>` : ''}
            <button class="btn-danger" data-remove="${c.id}">Xóa</button>
          </div>
        </div>`
      )
      .join('');

    wrap.querySelectorAll('[data-edit]').forEach((btn) =>
      btn.addEventListener('click', () => editConnection(Number(btn.dataset.edit)))
    );
    wrap.querySelectorAll('[data-activate]').forEach((btn) =>
      btn.addEventListener('click', () => activateConnection(Number(btn.dataset.activate)))
    );
    wrap.querySelectorAll('[data-toggle]').forEach((input) =>
      input.addEventListener('change', (e) => setLockedConnection(Number(input.dataset.toggle), !e.target.checked))
    );
    wrap.querySelectorAll('[data-remove]').forEach((btn) =>
      btn.addEventListener('click', () => removeConnection(Number(btn.dataset.remove)))
    );
  } catch (err) {
    showToast(err.message);
  }
}

async function activateConnection(id) {
  try {
    await apiFetch(`/api-connections/${id}/activate`, { method: 'POST' });
    showToast('Đã kích hoạt kết nối');
    await loadList();
  } catch (err) {
    showToast(err.message);
  }
}

async function setLockedConnection(id, locked) {
  // Bam vao cong tac se lam trinh duyet tu doi trang thai checkbox NGAY LAP TUC (truoc khi ham
  // nay chay) - neu nguoi dung bam Huy o hop xac nhan, hoac goi API that bai, phai ve lai danh
  // sach tu du lieu THAT tren server (loadList()) de cong tac tro ve dung trang thai cu, khong
  // de lai giao dien sai lech voi du lieu da luu.
  if (locked && !confirm('Tắt kết nối này? Kết nối sẽ không dùng được cho đến khi bật lại.')) {
    await loadList();
    return;
  }
  try {
    await apiFetch(`/api-connections/${id}/${locked ? 'lock' : 'unlock'}`, { method: 'POST' });
    showToast(locked ? 'Đã tắt kết nối' : 'Đã bật kết nối');
    await loadList();
  } catch (err) {
    showToast(err.message);
    await loadList();
  }
}

async function removeConnection(id) {
  if (!confirm('Xóa kết nối này? Không thể hoàn tác.')) return;
  try {
    await apiFetch(`/api-connections/${id}`, { method: 'DELETE' });
    showToast('Đã xóa kết nối');
    if (currentId === id) resetForm();
    await loadList();
  } catch (err) {
    showToast(err.message);
  }
}

async function editConnection(id) {
  try {
    const conn = await apiFetch(`/api-connections/${id}`);
    currentId = id;
    el('formTitle').textContent = `Sửa kết nối: ${conn.name}`;
    populateForm(conn);
    updateTestConnectionBanner();
    tabs.show('info');
    window.scrollTo({ top: 0 });
  } catch (err) {
    showToast(err.message);
  }
}

/** Hien ro TEN + BASE URL dang duoc dung khi bam "Test kiem tra"/"Test thu hoi" ben duoi form -
 * luon khop CHINH XAC du lieu test() thuc su gui di (doc truc tiep tu o Ten/Base URL tren form
 * tai thoi diem goi, khong phai tu currentId - xem testCheck()/testRedeem()). */
function updateTestConnectionBanner() {
  const name = el('f_name').value.trim();
  const baseUrl = el('f_baseUrl').value.trim();
  const text = el('testConnectionBannerText');
  if (!name && !baseUrl) {
    text.textContent = 'Chưa chọn kết nối nào để test - bấm "Sửa" 1 kết nối ở tab "Danh sách kết nối", hoặc điền Tên/Base URL ở tab "Thông tin & xác thực".';
  } else {
    text.textContent = `Đang test cho: "${name || '(chưa đặt tên)'}" — ${baseUrl || '(chưa có Base URL)'}`;
  }
}

function resetForm() {
  currentId = null;
  el('formTitle').textContent = 'Tạo kết nối mới';
  el('f_name').value = '';
  el('f_baseUrl').value = '';
  el('f_timeoutMs').value = 8000;
  el('f_filterModeExclude').checked = true;
  el('f_excludedCodePrefixes').value = '';
  el('f_allowedCodePrefixes').value = '';
  updatePrefixFilterModeVisibility();
  el('f_customCaCert').value = '';
  el('caCertDetails').open = false;
  el('f_customCaCertFile').value = '';

  // Dot ra soat sau phat hien: truoc day cac truong duoi day LUON bi ep ve gia tri trung tinh
  // (NONE/GET/PATH) du `defaults` (tu GET /api-connections/defaults) co tra ve gia tri khac -
  // khien admin phai tu tay sua lai toan bo moi lan tao ket noi moi, ke ca khi backend da co
  // san 1 mau khop dung voi Core API dang dung. Doc THAT SU tu `defaults` (con gia tri key/
  // password luon de trong - khong bao gio dien san bi mat qua ma nguon).
  el('f_authType').value = (defaults && defaults.authType) || 'NONE';
  el('f_authToken_bearer').value = '';
  el('f_authToken_bearer').placeholder = 'Nhập token';
  el('f_apiKeyHeaderName').value = (defaults && defaults.apiKeyHeaderName) || '';
  el('f_authToken_apikey').value = '';
  el('f_authToken_apikey').placeholder = 'Nhập API key';
  el('f_basicUsername').value = '';
  el('f_basicPassword').value = '';
  el('f_basicPassword').placeholder = 'Nhập password';

  el('f_checkMethod').value = (defaults && defaults.checkMethod) || 'GET';
  el('f_checkParamMode').value = (defaults && defaults.checkParamMode) || 'PATH';
  el('f_checkPath').value = (defaults && defaults.checkPath) || '/api/vouchers/{code}/status';
  el('f_checkParamName').value = (defaults && defaults.checkParamName) || 'voucherCode';
  const cm = (defaults && defaults.checkMapping) || {};
  el('f_check_statusPath').value = cm.statusPath || 'status';
  el('f_check_foundPath').value = cm.foundPath || '';
  el('f_check_serialPath').value = cm.serialPath || 'serial';
  el('f_check_valueAmtPath').value = cm.valueAmtPath || 'valueAmt';
  el('f_check_issueDatePath').value = cm.issueDatePath || 'issueDate';
  el('f_check_expiryDatePath').value = cm.expiryDatePath || 'expiryDate';
  el('f_check_usedAtStoreDatePath').value = cm.usedAtStoreDatePath || '';
  el('f_check_messagePath').value = cm.messagePath || 'message';
  setMapRows('checkStatusMapRows', cm.statusValueMap || {});

  el('f_redeemMethod').value = (defaults && defaults.redeemMethod) || 'POST';
  el('f_redeemParamMode').value = (defaults && defaults.redeemParamMode) || 'BODY';
  el('f_redeemPath').value = (defaults && defaults.redeemPath) || '/api/vouchers/{code}/redeem';
  el('f_redeemParamName').value = (defaults && defaults.redeemParamName) || 'voucherCode';
  el('f_redeemBodyTemplate').value = JSON.stringify((defaults && defaults.redeemBodyTemplate) || {}, null, 2);
  const rm = (defaults && defaults.redeemMapping) || {};
  el('f_redeem_successPath').value = rm.successPath || 'success';
  el('f_redeem_statusPath').value = rm.statusPath || 'status';
  el('f_redeem_transRefPath').value = rm.transRefPath || 'transRef';
  el('f_redeem_redeemedAtPath').value = rm.redeemedAtPath || 'redeemedAt';
  el('f_redeem_messagePath').value = rm.messagePath || 'message';
  setMapRows('redeemStatusMapRows', rm.statusValueMap || {});

  updateAuthFieldsVisibility();
  updateCheckParamNameVisibility();
  updateRedeemParamNameVisibility();
  el('testResultWrap').classList.add('hidden');
  el('confirmRedeemCheck').checked = false;
  el('testRedeemBtn').disabled = true;
  updateTestConnectionBanner();
}

function populateForm(conn) {
  el('f_name').value = conn.name || '';
  el('f_baseUrl').value = conn.baseUrl || '';
  el('f_timeoutMs').value = conn.timeoutMs || 8000;
  el('f_excludedCodePrefixes').value = (conn.excludedCodePrefixes || []).join(', ');
  el('f_allowedCodePrefixes').value = (conn.allowedCodePrefixes || []).join(', ');
  el(conn.codePrefixFilterMode === 'INCLUDE' ? 'f_filterModeInclude' : 'f_filterModeExclude').checked = true;
  updatePrefixFilterModeVisibility();
  el('f_customCaCert').value = conn.customCaCert || '';
  el('caCertDetails').open = Boolean(conn.customCaCert);
  el('f_customCaCertFile').value = '';
  el('f_authType').value = conn.authType || 'NONE';
  el('f_authToken_bearer').value = '';
  el('f_authToken_bearer').placeholder = conn.hasAuthToken ? '(Đã lưu - để trống để giữ nguyên)' : 'Nhập token';
  el('f_apiKeyHeaderName').value = conn.apiKeyHeaderName || '';
  el('f_authToken_apikey').value = '';
  el('f_authToken_apikey').placeholder = conn.hasAuthToken ? '(Đã lưu - để trống để giữ nguyên)' : 'Nhập API key';
  el('f_basicUsername').value = conn.basicUsername || '';
  el('f_basicPassword').value = '';
  el('f_basicPassword').placeholder = conn.hasBasicPassword ? '(Đã lưu - để trống để giữ nguyên)' : 'Nhập password';

  el('f_checkMethod').value = conn.checkMethod || 'GET';
  el('f_checkParamMode').value = conn.checkParamMode || 'PATH';
  el('f_checkPath').value = conn.checkPath || '';
  el('f_checkParamName').value = conn.checkParamName || 'voucherCode';
  const cm = conn.checkMapping || {};
  el('f_check_statusPath').value = cm.statusPath || '';
  el('f_check_foundPath').value = cm.foundPath || '';
  el('f_check_serialPath').value = cm.serialPath || '';
  el('f_check_valueAmtPath').value = cm.valueAmtPath || '';
  el('f_check_issueDatePath').value = cm.issueDatePath || '';
  el('f_check_expiryDatePath').value = cm.expiryDatePath || '';
  el('f_check_usedAtStoreDatePath').value = cm.usedAtStoreDatePath || '';
  el('f_check_messagePath').value = cm.messagePath || '';
  setMapRows('checkStatusMapRows', cm.statusValueMap || {});

  el('f_redeemMethod').value = conn.redeemMethod || 'POST';
  el('f_redeemParamMode').value = conn.redeemParamMode || 'BODY';
  el('f_redeemPath').value = conn.redeemPath || '';
  el('f_redeemParamName').value = conn.redeemParamName || 'voucherCode';
  el('f_redeemBodyTemplate').value = conn.redeemBodyTemplate ? JSON.stringify(conn.redeemBodyTemplate, null, 2) : '';
  const rm = conn.redeemMapping || {};
  el('f_redeem_successPath').value = rm.successPath || '';
  el('f_redeem_statusPath').value = rm.statusPath || '';
  el('f_redeem_transRefPath').value = rm.transRefPath || '';
  el('f_redeem_redeemedAtPath').value = rm.redeemedAtPath || '';
  el('f_redeem_messagePath').value = rm.messagePath || '';
  setMapRows('redeemStatusMapRows', rm.statusValueMap || {});

  updateAuthFieldsVisibility();
  updateCheckParamNameVisibility();
  updateRedeemParamNameVisibility();
  el('testResultWrap').classList.add('hidden');
  el('confirmRedeemCheck').checked = false;
  el('testRedeemBtn').disabled = true;
}

// Doc file chung chi CA (.pem/.crt...) tren may cua nguoi dung va dien thang vao textarea -
// IT doi tac thuong gui file, khong phai van ban dan tay - tien hon la bat ho tu mo file bang
// trinh soan thao roi copy/paste. Chi doc noi dung van ban (khong gui file len dau, FileReader
// chay hoan toan trong trinh duyet), nguoi dung van xem/sua lai duoc truoc khi bam Luu.
function handleCaCertFileUpload(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    el('f_customCaCert').value = String(reader.result || '').trim();
  };
  reader.onerror = () => showToast('Không đọc được file. Vui lòng thử lại hoặc dán nội dung trực tiếp.');
  reader.readAsText(file);
  e.target.value = ''; // cho phep chon lai CUNG 1 file lan nua (vd sau khi sua loi) ma van bat duoc su kien change
}

function updateAuthFieldsVisibility() {
  const type = el('f_authType').value;
  document.querySelectorAll('.authFields').forEach((div) => div.classList.add('hidden'));
  if (type !== 'NONE') {
    const target = el(`authFields_${type}`);
    if (target) target.classList.remove('hidden');
  }
}

function updateCheckParamNameVisibility() {
  const mode = el('f_checkParamMode').value;
  el('checkParamNameWrap').classList.toggle('hidden', mode === 'PATH');
}

function updateRedeemParamNameVisibility() {
  const mode = el('f_redeemParamMode').value;
  el('redeemParamNameWrap').classList.toggle('hidden', mode !== 'QUERY');
}

function getCodePrefixFilterMode() {
  return el('f_filterModeInclude').checked ? 'INCLUDE' : 'EXCLUDE';
}

function updatePrefixFilterModeVisibility() {
  const mode = getCodePrefixFilterMode();
  el('excludeModeFields').classList.toggle('hidden', mode === 'INCLUDE');
  el('includeModeFields').classList.toggle('hidden', mode !== 'INCLUDE');
}

function addMapRow(containerId, rawKey = '', mappedValue = '') {
  const container = el(containerId);
  const row = document.createElement('div');
  row.className = 'maprow';
  row.innerHTML = `
    <input placeholder="Giá trị Core API trả về (vd: 0)" class="mk" value="${escapeHtml(rawKey)}" />
    <input placeholder="Trạng thái chuẩn (vd: UNUSED)" class="mv" value="${escapeHtml(mappedValue)}" />
    <button type="button" class="btn-secondary">Xóa</button>
  `;
  row.querySelector('button').addEventListener('click', () => row.remove());
  container.appendChild(row);
}

function setMapRows(containerId, obj) {
  const container = el(containerId);
  container.innerHTML = '';
  Object.entries(obj || {}).forEach(([k, v]) => addMapRow(containerId, k, v));
}

function getMapRows(containerId) {
  const result = {};
  el(containerId)
    .querySelectorAll('.maprow')
    .forEach((row) => {
      const k = row.querySelector('.mk').value.trim();
      const v = row.querySelector('.mv').value.trim();
      if (k && v) result[k] = v;
    });
  return result;
}

function readAuthTokenField() {
  const type = el('f_authType').value;
  if (type === 'BEARER') return el('f_authToken_bearer').value;
  if (type === 'API_KEY_HEADER') return el('f_authToken_apikey').value;
  return '';
}

function collectFormData() {
  let redeemBodyTemplate = null;
  const raw = el('f_redeemBodyTemplate').value.trim();
  if (raw) {
    try {
      redeemBodyTemplate = JSON.parse(raw);
    } catch (err) {
      throw new Error('Body template (Redeem) không phải JSON hợp lệ: ' + err.message);
    }
  }

  return {
    name: el('f_name').value.trim(),
    baseUrl: el('f_baseUrl').value.trim(),
    timeoutMs: Number(el('f_timeoutMs').value) || 8000,
    codePrefixFilterMode: getCodePrefixFilterMode(),
    excludedCodePrefixes: el('f_excludedCodePrefixes').value.trim() || null,
    allowedCodePrefixes: el('f_allowedCodePrefixes').value.trim() || null,
    customCaCert: el('f_customCaCert').value.trim() || null,
    authType: el('f_authType').value,
    authToken: readAuthTokenField(),
    apiKeyHeaderName: el('f_apiKeyHeaderName').value.trim(),
    basicUsername: el('f_basicUsername').value.trim(),
    basicPassword: el('f_basicPassword').value,

    checkMethod: el('f_checkMethod').value,
    checkPath: el('f_checkPath').value.trim(),
    checkParamMode: el('f_checkParamMode').value,
    checkParamName: el('f_checkParamName').value.trim(),
    checkMapping: {
      statusPath: el('f_check_statusPath').value.trim(),
      foundPath: el('f_check_foundPath').value.trim() || undefined,
      serialPath: el('f_check_serialPath').value.trim() || undefined,
      valueAmtPath: el('f_check_valueAmtPath').value.trim() || undefined,
      issueDatePath: el('f_check_issueDatePath').value.trim() || undefined,
      expiryDatePath: el('f_check_expiryDatePath').value.trim() || undefined,
      usedAtStoreDatePath: el('f_check_usedAtStoreDatePath').value.trim() || undefined,
      messagePath: el('f_check_messagePath').value.trim() || undefined,
      statusValueMap: getMapRows('checkStatusMapRows'),
    },

    redeemMethod: el('f_redeemMethod').value,
    redeemPath: el('f_redeemPath').value.trim(),
    redeemParamMode: el('f_redeemParamMode').value,
    redeemParamName: el('f_redeemParamName').value.trim(),
    redeemBodyTemplate,
    redeemMapping: {
      successPath: el('f_redeem_successPath').value.trim(),
      statusPath: el('f_redeem_statusPath').value.trim() || undefined,
      transRefPath: el('f_redeem_transRefPath').value.trim() || undefined,
      redeemedAtPath: el('f_redeem_redeemedAtPath').value.trim() || undefined,
      messagePath: el('f_redeem_messagePath').value.trim() || undefined,
      statusValueMap: getMapRows('redeemStatusMapRows'),
    },
  };
}

async function save(activateAfter) {
  let payload;
  try {
    payload = collectFormData();
  } catch (err) {
    showToast(err.message);
    return;
  }
  if (!payload.name || !payload.baseUrl || !payload.checkPath || !payload.redeemPath) {
    // Cac o bat buoc nam o 3 tab khac nhau - mo dung tab con thieu de nguoi dung thay ngay.
    tabs.show(!payload.name || !payload.baseUrl ? 'info' : (!payload.checkPath ? 'check' : 'redeem'));
    showToast('Vui lòng nhập Tên, Base URL, Path kiểm tra và Path thu hồi');
    return;
  }
  if (payload.codePrefixFilterMode === 'INCLUDE' && !payload.allowedCodePrefixes) {
    tabs.show('info');
    showToast('Đã chọn "Chỉ chấp nhận tiền tố" nhưng chưa nhập tiền tố nào - vui lòng nhập ít nhất 1 tiền tố được chấp nhận.');
    return;
  }

  try {
    let id = currentId;
    if (id) {
      await apiFetch(`/api-connections/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      const created = await apiFetch('/api-connections', { method: 'POST', body: JSON.stringify(payload) });
      id = created.id;
      currentId = id;
    }
    el('formTitle').textContent = `Sửa kết nối: ${payload.name}`;
    if (activateAfter) {
      await apiFetch(`/api-connections/${id}/activate`, { method: 'POST' });
    }
    showToast(activateAfter ? 'Đã lưu và kích hoạt kết nối' : 'Đã lưu kết nối');
    await loadList();
  } catch (err) {
    showToast(err.message);
  }
}

async function testCheck() {
  const voucherCode = el('testVoucherCode').value.trim();
  if (!voucherCode) return showToast('Nhập mã voucher để test');

  let connection;
  try {
    connection = collectFormData();
  } catch (err) {
    return showToast(err.message);
  }

  const body = { voucherCode, connection };
  if (currentId) body.connectionId = currentId;

  el('testCheckBtn').disabled = true;
  try {
    const data = await apiFetch('/api-connections/test-check', { method: 'POST', body: JSON.stringify(body) });
    renderTestResult(data);
  } catch (err) {
    showToast(err.message);
  } finally {
    el('testCheckBtn').disabled = false;
  }
}

async function testRedeem() {
  const voucherCode = el('testVoucherCode').value.trim();
  if (!voucherCode) return showToast('Nhập mã voucher để test');
  if (!el('confirmRedeemCheck').checked) return showToast('Bạn cần xác nhận hiểu rõ rủi ro trước khi test thu hồi');
  if (!confirm(`Bạn chắc chắn muốn TIÊU THẬT voucher "${voucherCode}" trên hệ thống Core?`)) return;

  let connection;
  try {
    connection = collectFormData();
  } catch (err) {
    return showToast(err.message);
  }

  const body = { voucherCode, connection, confirmRedeem: true };
  if (currentId) body.connectionId = currentId;

  el('testRedeemBtn').disabled = true;
  try {
    const data = await apiFetch('/api-connections/test-redeem', { method: 'POST', body: JSON.stringify(body) });
    renderTestResult(data);
  } catch (err) {
    showToast(err.message);
  } finally {
    el('testRedeemBtn').disabled = false;
  }
}

function renderTestResult(data) {
  el('testResultWrap').classList.remove('hidden');
  el('testMeta').textContent = `HTTP ${data.httpStatus ?? '-'} - ${data.latencyMs ?? '-'} ms - ${data.requestUrl || ''}`;

  const n = data.normalized || {};
  el('testNormalized').innerHTML = `
    ${data.recorded ? `<div class="notice-warn">Voucher đã bị trừ thật và đã ghi vào báo cáo. Người thực hiện: <strong>${escapeHtml(data.recorded.userName)}</strong>, mã giao dịch <strong>${escapeHtml(data.recorded.transNum)}</strong>.</div>` : ''}
    ${data.recorded === null ? '<div class="notice-warn">Core không trừ voucher này nên không ghi vào báo cáo.</div>' : ''}
    <div class="info-row"><span class="k">Trạng thái chuẩn hóa</span><span class="v">${escapeHtml(n.status || '-')}</span></div>
    ${n.found !== undefined ? `<div class="info-row"><span class="k">found</span><span class="v">${n.found}</span></div>` : ''}
    ${n.voucherSerial ? `<div class="info-row"><span class="k">Số serial</span><span class="v">${escapeHtml(n.voucherSerial)}</span></div>` : ''}
    ${n.valueAmt != null ? `<div class="info-row"><span class="k">Mệnh giá</span><span class="v">${fmtMoney(n.valueAmt)}</span></div>` : ''}
    ${n.issueDate ? `<div class="info-row"><span class="k">Ngày cấp</span><span class="v">${escapeHtml(fmtDate(n.issueDate))}</span></div>` : ''}
    ${n.expiryDate ? `<div class="info-row"><span class="k">Hạn sử dụng</span><span class="v">${escapeHtml(fmtDate(n.expiryDate))}</span></div>` : ''}
    ${n.usedAtStoreDate ? `<div class="info-row"><span class="k">Thời gian tiêu tại cửa hàng</span><span class="v">${escapeHtml(fmtDate(n.usedAtStoreDate))}</span></div>` : ''}
    ${n.success !== undefined ? `<div class="info-row"><span class="k">success</span><span class="v">${n.success}</span></div>` : ''}
    ${n.transRef ? `<div class="info-row"><span class="k">Mã giao dịch (transRef)</span><span class="v">${escapeHtml(n.transRef)}</span></div>` : ''}
    ${n.message ? `<div class="info-row"><span class="k">Thông báo</span><span class="v">${escapeHtml(n.message)}</span></div>` : ''}
  `;
  el('testRaw').textContent = JSON.stringify(data.raw, null, 2);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

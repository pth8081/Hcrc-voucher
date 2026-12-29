const { sql, getPool } = require('../config/db');
const emailGatewayService = require('./emailGatewayService');
const logger = require('../utils/logger');
const { ALERT_DAYS: ATTEMPT_ALERT_DAYS } = require('./redeemAttemptService');
const { SYNC_PROC_NAME, MAX_REJECTED_ATTEMPTS, REJECTED_ATTEMPTS_SQL } = require('../utils/syncConstants');

/**
 * Canh bao cho quan tri ve voucher co nguy co LECH giua app va Core (v4.26). Truoc day 2 truong hop
 * duoi day chi nam im trong bang log, khong ai biet cho den khi cua hang phan anh (su co 14/12):
 *  - stuck: app da thu hoi (khach da dung) nhung Core CHUA xac nhan -> voucher con tieu duoc o
 *    kenh khac (quay sieu thi).
 *    Tu v4.29 app khong con tao ra truong hop nay, chi con voucher cu.
 *  - unrecorded: Core da tru voucher nhung app khong ghi duoc giao dich -> thieu trong bao cao.
 *  - charged: mat ket noi luc thu hoi, thu ngan khong bam lai, sau do hoi ra Core DA tru (v4.29).
 * Bao qua 2 kenh: dai canh bao + tab "Can xu ly" (Nhat ky he thong), va email cho tai khoan quan tri
 * co khai bao email (neu da cau hinh SMTP).
 */
const STUCK_MINUTES = 30;
const UNRECORDED_DAYS = 14;
const MAX_ROWS = 100;

async function listOpenAlerts() {
  const pool = await getPool();
  const stuck = await pool
    .request()
    .input('minutes', sql.Int, STUCK_MINUTES)
    .input('proName', sql.NVarChar(150), SYNC_PROC_NAME)
    .query(`
      SELECT TOP (${MAX_ROWS}) v.TRANS_NUM AS transNum, v.Voucher_Code AS voucherCode, v.User_Name AS userName,
        v.Location_DetailName AS locationName, v.VALUE_AMT AS valueAmt, c.ConnectionName AS connectionName,
        DATEADD(HOUR, -7, v.Created_Date) AS createdDate, ${REJECTED_ATTEMPTS_SQL} AS rejectedAttempts
      FROM dbo.VOUCHER_SYNC v
      LEFT JOIN dbo.VoucherRedemptionConnections c ON c.TransNum = v.TRANS_NUM
      WHERE v.Sync = 'N' AND v.Computer_name = 'PARTNER_REDEMPTION_APP' AND v.Status = 'REDEEMED'
        AND v.Created_Date < DATEADD(MINUTE, -@minutes, GETDATE())
      ORDER BY v.Created_Date ASC
    `);

  // VoucherCode o log la ma QUET (co the co tien to "C"), con VOUCHER_SYNC luu serial 12 ky tu.
  const unrecorded = await pool
    .request()
    .input('days', sql.Int, UNRECORDED_DAYS)
    .query(`
      SELECT TOP (${MAX_ROWS}) l.VoucherCode AS voucherCode, l.UserName AS userName,
        COALESCE((SELECT TOP 1 d.LocationName FROM dbo.Locations_Detail d WHERE LTRIM(RTRIM(d.LocationCode)) = LTRIM(RTRIM(l.LocationsDetail))), l.LocationsDetail) AS locationName,
        l.ValueAmt AS valueAmt, l.ConnectionName AS connectionName, l.CoreApiMessage AS message,
        DATEADD(HOUR, -7, l.CreatedDate) AS createdDate
      FROM dbo.VoucherScanLogs l
      WHERE l.ResultStatus = 'ERROR_UNRECORDED' AND l.CreatedDate > DATEADD(DAY, -@days, GETDATE())
        AND NOT EXISTS (
          SELECT 1 FROM dbo.VOUCHER_SYNC v
          WHERE v.Voucher_Code = l.VoucherCode
             OR (LEN(l.VoucherCode) > 12 AND v.Voucher_Code = RIGHT(l.VoucherCode, 12))
        )
      ORDER BY l.CreatedDate DESC
    `);

  const charged = await pool
    .request()
    .input('days', sql.Int, ATTEMPT_ALERT_DAYS)
    .query(`
      SELECT TOP (${MAX_ROWS}) * FROM (
        SELECT a.TransNum AS transNum, a.SyncCode AS voucherCode, a.UserName AS userName,
          COALESCE((SELECT TOP 1 d.LocationName FROM dbo.Locations_Detail d WHERE LTRIM(RTRIM(d.LocationCode)) = a.LocationCode), a.LocationCode) AS locationName,
          a.ValueAmt AS valueAmt, a.ConnectionName AS connectionName, DATEADD(HOUR, -7, a.CreatedDate) AS createdDate,
          ROW_NUMBER() OVER (PARTITION BY a.SyncCode ORDER BY a.CreatedDate DESC) AS rn
        FROM dbo.VoucherRedeemAttempts a
        WHERE a.Status = 'CHARGED' AND a.CreatedDate > DATEADD(DAY, -@days, GETDATE())
          AND NOT EXISTS (SELECT 1 FROM dbo.VOUCHER_SYNC v WHERE v.Voucher_Code = a.SyncCode)
      ) q
      WHERE q.rn = 1
      ORDER BY q.createdDate DESC
    `);

  const trim = (value) => (value === null || value === undefined ? null : String(value).trim());
  const toDto = (type) => (r) => ({
    type,
    transNum: trim(r.transNum),
    voucherCode: trim(r.voucherCode),
    userName: trim(r.userName),
    locationName: trim(r.locationName),
    connectionName: r.connectionName || null,
    valueAmt: r.valueAmt === null ? null : Number(r.valueAmt),
    createdDate: r.createdDate,
    // Core tu choi qua nhieu lan: job da ngung thu, phai co nguoi xu ly.
    needsManualAction: type !== 'STUCK' || r.rejectedAttempts >= MAX_REJECTED_ATTEMPTS,
    message: r.message || null,
  });
  return [...unrecorded.recordset.map(toDto('UNRECORDED')), ...charged.recordset.map(toDto('CHARGED')), ...stuck.recordset.map(toDto('STUCK'))];
}

async function listAdminEmails() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT DISTINCT LTRIM(RTRIM(p.Email)) AS email
    FROM dbo.Users u
    INNER JOIN dbo.VoucherAppPermissions p ON p.UserId = u.UserID
    LEFT JOIN dbo.UserAccountSchedule s ON s.UserId = u.UserID
    WHERE u.status = 1 AND LTRIM(RTRIM(ISNULL(p.Email, ''))) <> '' AND ISNULL(s.IsDeleted, 0) = 0
      AND (s.ActiveUntil IS NULL OR s.ActiveUntil > GETDATE())
  `);
  return result.recordset.map((r) => r.email);
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '-' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

/** Gui email cho moi tai khoan quan tri co khai bao email. KHONG BAO GIO nem loi: canh bao la viec
 * phu, khong duoc lam hong luong thu hoi/job dang goi no. Tra ve true neu da gui. */
async function emailAdmins(subject, html) {
  try {
    const to = await listAdminEmails();
    if (!to.length) return false;
    await emailGatewayService.sendMail({ to: to.join(', '), subject: `[HCRC Voucher] ${subject}`, html });
    return true;
  } catch (err) {
    logger.warn({ err: err.message }, 'Khong gui duoc email canh bao cho quan tri');
    return false;
  }
}

function notifyUnrecorded({ voucherCode, transNum, username, message }) {
  return emailAdmins(
    `KHẨN: Core đã trừ voucher ${voucherCode} nhưng app không ghi được`,
    `<p>Core đã xác nhận thu hồi voucher <b>${escapeHtml(voucherCode)}</b> nhưng hệ thống không ghi được giao dịch, nên voucher này <b>đang thiếu trong báo cáo</b>.</p>
     <p>Người thu hồi: ${escapeHtml(username)}<br/>Mã giao dịch: ${escapeHtml(transNum)}<br/>Lỗi: ${escapeHtml(message)}</p>
     <p>Không quét lại mã này. Vui lòng xem mục <b>Nhật ký hệ thống &gt; Cần xử lý</b>.</p>`
  );
}

// Chi gui email khi co voucher ket MOI (chua bao lan nao ke tu luc khoi dong), tranh gui lap moi 5 phut.
const notifiedStuck = new Set();
async function notifyStuck() {
  const stuck = (await listOpenAlerts()).filter((a) => a.type === 'STUCK');
  if (!stuck.some((a) => !notifiedStuck.has(a.transNum))) return false;
  const rows = stuck
    .slice(0, 30)
    .map((a) => `<li>${escapeHtml(a.voucherCode)} - ${escapeHtml(a.locationName)} - ${escapeHtml(a.userName)}</li>`)
    .join('');
  const sent = await emailAdmins(
    `${stuck.length} voucher chưa được Core xác nhận`,
    `<p>Các voucher sau đã thu hồi tại cửa hàng nhưng Core <b>chưa xác nhận sau ${STUCK_MINUTES} phút</b>, nên có thể còn tiêu được ở nơi khác:</p>
     <ul>${rows}</ul><p>Hệ thống vẫn đang tự gửi lại. Vui lòng kiểm tra kết nối tới Core và xem mục <b>Nhật ký hệ thống &gt; Cần xử lý</b>.</p>`
  );
  if (sent) stuck.forEach((a) => notifiedStuck.add(a.transNum));
  return sent;
}

/** Goi ngay sau khi job phat hien them voucher CHARGED - moi voucher chi vao trang thai nay 1 lan. */
async function notifyCharged() {
  const charged = (await listOpenAlerts()).filter((a) => a.type === 'CHARGED');
  if (!charged.length) return false;
  const rows = charged
    .slice(0, 30)
    .map((a) => `<li>${escapeHtml(a.voucherCode)} - ${escapeHtml(a.locationName)} - ${escapeHtml(a.userName)}</li>`)
    .join('');
  return emailAdmins(
    `${charged.length} voucher Core đã trừ nhưng chưa ghi nhận`,
    `<p>Các voucher sau bị mất kết nối lúc thu hồi, cửa hàng không bấm thử lại, nhưng <b>Core đã trừ</b>:</p>
     <ul>${rows}</ul><p>Vui lòng hỏi cửa hàng đã nhận voucher của khách chưa, rồi xem mục <b>Nhật ký hệ thống &gt; Cần xử lý</b>.</p>`
  );
}

module.exports = { listOpenAlerts, notifyUnrecorded, notifyStuck, notifyCharged };

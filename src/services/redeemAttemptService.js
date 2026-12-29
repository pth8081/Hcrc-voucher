const { sql, getPool } = require('../config/db');
const coreVoucherService = require('./coreVoucherService');
const logger = require('../utils/logger');

const { VOUCHER_STATUS } = coreVoucherService;

/**
 * Lan gui lenh tru bi mat ket noi, chua ro Core da tru hay chua (v4.29) - xem sql/056.
 *
 * Chi trong khoang nay thi "Core bao da dung" moi duoc hieu la do CHINH lan gui truoc. Lau hon thi
 * voucher co the da bi tieu o noi khac trong luc cho, phai de nguoi doi soat.
 */
const RETRY_WINDOW_MINUTES = 30;
const ALERT_DAYS = 14;
const REVIEW_BATCH_SIZE = 20;

function toSafeDate(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

async function saveAttempt({ transNum, voucherCode, syncCode, connectionId, user, precheck, errorMessage }) {
  const pool = await getPool();
  await pool
    .request()
    .input('transNum', sql.Char(18), transNum)
    .input('voucherCode', sql.NVarChar(24), voucherCode)
    .input('syncCode', sql.NVarChar(24), syncCode)
    .input('connectionId', sql.Int, connectionId || null)
    .input('connectionName', sql.NVarChar(100), precheck.connectionName || null)
    .input('userId', sql.Int, user.userId)
    .input('userName', sql.NVarChar(100), String(user.fullName || user.username || '').trim().slice(0, 100))
    .input('locationCode', sql.NVarChar(100), String(user.locationsDetail || '').trim())
    .input('valueAmt', sql.Numeric(18, 2), precheck.valueAmt === undefined ? null : precheck.valueAmt)
    .input('expiryDate', sql.DateTime, toSafeDate(precheck.expiryDate))
    .input('errorMessage', sql.NVarChar(500), String(errorMessage || '').slice(0, 500))
    .query(`
      INSERT INTO dbo.VoucherRedeemAttempts
        (TransNum, VoucherCode, SyncCode, ConnectionId, ConnectionName, UserId, UserName, LocationCode, ValueAmt, ExpiryDate, ErrorMessage)
      VALUES
        (@transNum, @voucherCode, @syncCode, @connectionId, @connectionName, @userId, @userName, @locationCode, @valueAmt, @expiryDate, @errorMessage)
    `);
}

/** Lan gui chua ro ket qua cua CUNG diem tieu + CUNG he thong cho ma nay. `isRecent` = con trong khoang
 * duoc tu ghi nhan. Tra ve null neu khong co. */
async function findOpenAttempt({ voucherCode, syncCode, connectionId, user }) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('voucherCode', sql.NVarChar(24), voucherCode)
    .input('syncCode', sql.NVarChar(24), syncCode || voucherCode)
    .input('connectionId', sql.Int, connectionId || null)
    .input('locationCode', sql.NVarChar(100), String(user.locationsDetail || '').trim())
    .input('minutes', sql.Int, RETRY_WINDOW_MINUTES)
    .input('days', sql.Int, ALERT_DAYS)
    .query(`
      SELECT TOP 1 a.TransNum, a.SyncCode, a.ValueAmt, a.ExpiryDate, a.ConnectionName,
        CASE WHEN a.Status = 'PENDING' AND a.CreatedDate > DATEADD(MINUTE, -@minutes, GETDATE()) THEN 1 ELSE 0 END AS IsRecent
      FROM dbo.VoucherRedeemAttempts a
      WHERE a.Status IN ('PENDING', 'CHARGED') AND a.CreatedDate > DATEADD(DAY, -@days, GETDATE())
        AND (a.VoucherCode = @voucherCode OR a.SyncCode IN (@voucherCode, @syncCode))
        AND a.LocationCode = @locationCode AND ISNULL(a.ConnectionId, 0) = ISNULL(@connectionId, 0)
        AND NOT EXISTS (SELECT 1 FROM dbo.VOUCHER_SYNC v WHERE v.Voucher_Code = a.SyncCode)
      ORDER BY a.CreatedDate DESC
    `);
  const row = result.recordset[0];
  if (!row) return null;
  return {
    transNum: row.TransNum.trim(),
    syncCode: row.SyncCode,
    valueAmt: row.ValueAmt === null ? undefined : Number(row.ValueAmt),
    expiryDate: row.ExpiryDate,
    connectionName: row.ConnectionName,
    isRecent: !!row.IsRecent,
  };
}

async function setStatus(syncCode, status) {
  const pool = await getPool();
  await pool
    .request()
    .input('syncCode', sql.NVarChar(24), syncCode)
    .input('status', sql.NVarChar(10), status)
    .query(`
      UPDATE dbo.VoucherRedeemAttempts SET Status = @status, ResolvedDate = GETDATE()
      WHERE SyncCode = @syncCode AND Status = 'PENDING'
    `);
}

/**
 * Job nen: thu ngan khong bam lai nua (khach tra tien mat, dong trang...) thi hoi Core cho ro. Chi HOI,
 * khong bao gio tru hay ghi giao dich. Core bao da dung -> CHARGED, quan tri duoc canh bao
 * (criticalAlertService.js). Van mat ket noi -> de lan chay sau.
 */
async function reviewStaleAttempts() {
  const pool = await getPool();
  const { recordset } = await pool
    .request()
    .input('minutes', sql.Int, RETRY_WINDOW_MINUTES)
    .input('days', sql.Int, ALERT_DAYS)
    .query(`
      SELECT TOP (${REVIEW_BATCH_SIZE}) a.SyncCode, MAX(a.VoucherCode) AS VoucherCode, a.ConnectionId,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.VOUCHER_SYNC v WHERE v.Voucher_Code = a.SyncCode) THEN 1 ELSE 0 END AS IsRecorded
      FROM dbo.VoucherRedeemAttempts a
      WHERE a.Status = 'PENDING' AND a.CreatedDate > DATEADD(DAY, -@days, GETDATE())
      GROUP BY a.SyncCode, a.ConnectionId
      HAVING MAX(a.CreatedDate) < DATEADD(MINUTE, -@minutes, GETDATE())
      ORDER BY MAX(a.CreatedDate) DESC
    `);

  const summary = { cleared: 0, charged: 0 };
  const downConnections = new Set();
  for (const row of recordset) {
    if (downConnections.has(row.ConnectionId)) continue;
    try {
      let status = 'RECORDED';
      if (!row.IsRecorded) {
        const result = await coreVoucherService.checkVoucher(row.VoucherCode, { connectionId: row.ConnectionId });
        if (result.status === VOUCHER_STATUS.USED && !result.usedAtStoreDate) status = 'CHARGED';
        else if (Object.values(VOUCHER_STATUS).includes(result.status) && result.status !== VOUCHER_STATUS.NOT_FOUND) status = 'CLEARED';
        else continue; // Core tra loi tam thoi (sai API key, gioi han toc do...) - chua ket luan duoc.
      }
      await setStatus(row.SyncCode, status);
      if (status === 'CLEARED') summary.cleared += 1;
      if (status === 'CHARGED') summary.charged += 1;
    } catch (err) {
      if (err.coreUnreachable !== false) downConnections.add(row.ConnectionId);
      logger.warn({ err: err.message, voucherCode: row.VoucherCode }, 'Chua hoi lai duoc Core ve lan thu hoi bi mat ket noi');
    }
  }
  return summary;
}

module.exports = { saveAttempt, findOpenAttempt, reviewStaleAttempts, ALERT_DAYS };

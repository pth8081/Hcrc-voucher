const { sql, getPool } = require('../config/db');

// Cat bot chuoi dai hon do rong cot THAT truoc khi ghi - ham nay dung de ghi CANH BAO KHAN
// CAP (vd coreConfirmedSuccess o voucherService.js), nen KHONG duoc phep tu van bi loi SQL
// "truncate" ma mat luon ca canh bao (da xay ra that: 1 dot ra soat phat hien ca buoc ghi
// VOUCHER_SYNC LAN buoc ghi canh bao deu that bai vi chenh do dai cot, chi con console.error
// la kenh du phong cuoi cung con hoat dong).
function cap(value, maxLen) {
  if (value === null || value === undefined) return null;
  return String(value).slice(0, maxLen);
}

/**
 * Ghi log HE THONG (khac voi VoucherScanLogs la log THAO TAC NGUOI DUNG) vao bang
 * Voucher_Exelogs co san trong schema goc - dung dung dung y ban dau cua bang nay:
 * theo doi cac lan chay tien trinh dong bo/tich hop voi he thong trung tam.
 */
async function logExecution({ proName, pKey, uniqueIdGroup, status, message, detail, syncRecord }) {
  const pool = await getPool();
  await pool
    .request()
    // Do rong THAT cua Voucher_Exelogs (bang legacy co san, KHAC voi gia dinh ban dau trong
    // code - xac nhan qua INFORMATION_SCHEMA.COLUMNS production): Messenger(500), p_tatus(10),
    // p_key(30), pro_name(150), UniqueID_Group(50). Gia tri 'FAILED_CRITICAL' (16 ky tu) VUOT
    // QUA p_tatus(10) - chinh la nguyen nhan lam MAT CA canh bao khan cap trong su co thuc te
    // (xem CHANGELOG v4.19) - da doi ten ngan hon ('CRITICAL') o voucherService.js.
    .input('messenger', sql.NVarChar(500), cap(message, 500))
    .input('pTatus', sql.NVarChar(10), cap(status, 10))
    .input('pKey', sql.NVarChar(30), cap(pKey, 30))
    .input('proName', sql.NVarChar(150), cap(proName, 150))
    .input('uniqueIdGroup', sql.NVarChar(50), cap(uniqueIdGroup, 50))
    .input('syncRecord', sql.Int, syncRecord === undefined || syncRecord === null ? null : syncRecord)
    .input('iDesc', sql.NVarChar(sql.MAX), detail || null)
    .query(`
      INSERT INTO dbo.Voucher_Exelogs
        (Messenger, p_tatus, p_key, pro_name, UniqueID_Group, createdate, Sync_Record, iDesc)
      VALUES
        (@messenger, @pTatus, @pKey, @proName, @uniqueIdGroup, GETDATE(), @syncRecord, @iDesc)
    `);
}

/**
 * Dem tong so lan dong bo THAT BAI da ghi nhan cho 1 p_key, dung de gioi han so lan
 * retry (Voucher_Exelogs.createdate chi co do phan giai theo NGAY trong schema goc,
 * nen dem theo tong so lan thay vi theo khung gio de tranh sai lech).
 */
async function countFailedAttempts({ proName, pKey }) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('proName', sql.NVarChar(150), proName)
    .input('pKey', sql.NVarChar(30), pKey)
    .query(`
      SELECT COUNT(*) AS Attempts
      FROM dbo.Voucher_Exelogs
      WHERE pro_name = @proName AND p_key = @pKey AND p_tatus = 'FAILED'
    `);
  return result.recordset[0]?.Attempts || 0;
}

module.exports = { logExecution, countFailedAttempts };

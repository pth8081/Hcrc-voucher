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
    .input('messenger', sql.NVarChar(1000), cap(message, 1000))
    .input('pTatus', sql.NVarChar(20), cap(status, 20))
    .input('pKey', sql.NVarChar(60), cap(pKey, 60))
    .input('proName', sql.NVarChar(300), cap(proName, 300))
    .input('uniqueIdGroup', sql.NVarChar(100), cap(uniqueIdGroup, 100))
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
    .input('proName', sql.NVarChar(300), proName)
    .input('pKey', sql.NVarChar(60), pKey)
    .query(`
      SELECT COUNT(*) AS Attempts
      FROM dbo.Voucher_Exelogs
      WHERE pro_name = @proName AND p_key = @pKey AND p_tatus = 'FAILED'
    `);
  return result.recordset[0]?.Attempts || 0;
}

module.exports = { logExecution, countFailedAttempts };

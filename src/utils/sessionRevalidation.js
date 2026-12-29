const { sql, getPool } = require('../config/db');
const userScheduleService = require('../services/userScheduleService');

/**
 * H1: JWT chi "chup" role/trang thai tai khoan LUC DANG NHAP (xem authService.issueSession) -
 * neu 1 admin bi khoa/xoa/het han sau do, token cu cua ho van con hop le den khi het han (mac
 * dinh 8h, JWT_EXPIRES_IN) vi middleware xac thuc truoc day CHI kiem tra chu ky JWT, khong doi
 * chieu lai voi CSDL. Module nay kiem tra lai trang thai MOI NHAT (status/IsDeleted/lich hieu
 * luc) tu CSDL, nhung dung 1 cache TTL ngan (khong phai 1 DB round-trip moi request) de khong
 * lam cham moi API. Ket qua: 1 tai khoan bi khoa/xoa co hieu luc gan nhu ngay lap tuc (trong
 * vong TTL_MS, hoac NGAY LAP TUC neu goi invalidate() luc khoa/xoa - xem userScheduleService
 * caller trong user.controller.js) thay vi phai cho den khi token het han.
 */
const TTL_MS = 30 * 1000;
const cache = new Map(); // userId -> { exists, role, isDeleted, activeState, passwordChangedAt, expiresAt }

async function getFreshUserState(userId) {
  const cached = cache.get(userId);
  if (cached && cached.expiresAt > Date.now()) return cached;

  const pool = await getPool();
  const result = await pool
    .request()
    .input('userId', sql.Int, userId)
    .query(`
      SELECT u.status AS role, u.Locations_Group AS locationsGroup, u.Locations_Detail AS locationsDetail, s.ActiveFrom, s.ActiveUntil, ISNULL(s.IsDeleted, 0) AS isDeleted,
             p.PasswordVersion AS passwordVersion, p.SessionVersion AS sessionVersion
      FROM dbo.Users u
      LEFT JOIN dbo.UserAccountSchedule s ON s.UserId = u.UserID
      LEFT JOIN dbo.UserPasswordPolicy p ON p.UserId = u.UserID
      WHERE u.UserID = @userId
    `);
  const row = result.recordset[0];
  const state = row
    ? {
        exists: true,
        role: row.role,
        locationsGroup: row.locationsGroup,
        locationsDetail: row.locationsDetail,
        isDeleted: !!row.isDeleted,
        activeState: userScheduleService.evaluate({ ActiveFrom: row.ActiveFrom, ActiveUntil: row.ActiveUntil }).state,
        // Doi chieu voi "passwordVersion" nhung san trong JWT luc cap (authService.js#issueSession)
        // o middleware/auth.js - token mang version CU HON se bi tu choi, dong khe ho "token cu
        // van dung duoc binh thuong du mat khau da bi doi de khoa ke gia mao". Chua co dong
        // UserPasswordPolicy (tai khoan chua tung doi mat khau qua app nay) = version goc (1).
        passwordVersion: row.passwordVersion != null ? row.passwordVersion : 1,
        // "1 tai khoan = 1 phien dang nhap dang hoat dong" (xem sql/036) - cung co che so
        // nguyen voi passwordVersion o tren nhung so sanh BANG (khong phai "<"), vi BAT KY lan
        // dang nhap MOI nao (khong chi doi mat khau) cung tang gia tri nay - token mang gia tri
        // KHAC gia tri hien tai (ca cu hon LAN moi hon, du moi hon thuc te khong xay ra) deu bi
        // coi la da "lac hau" boi 1 lan dang nhap khac. Chua co dong = version goc (1).
        sessionVersion: row.sessionVersion != null ? row.sessionVersion : 1,
      }
    : { exists: false };

  const entry = { ...state, expiresAt: Date.now() + TTL_MS };
  cache.set(userId, entry);
  return entry;
}

/** Goi khi admin khoa/xoa/mo/khoi phuc 1 tai khoan de thay doi co hieu luc NGAY, khong can
 * cho het TTL_MS. */
function invalidate(userId) {
  cache.delete(Number(userId));
}

module.exports = { getFreshUserState, invalidate };

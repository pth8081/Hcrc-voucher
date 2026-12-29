const bcrypt = require('bcryptjs');
const { sql, getPool } = require('../config/db');
const permissionService = require('./permissionService');
const passwordPolicyService = require('./passwordPolicyService');
const sessionRevalidation = require('../utils/sessionRevalidation');

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.publicMessage = message;
  return err;
}

/** M7: vai API quan tri (doi diem tieu, sua ho ten, gan quyen...) truoc day chi UPDATE thang
 * theo userId ma khong kiem tra tai khoan do co that su ton tai khong - go nham/gia mao 1
 * userId khong ton tai se khien UPDATE anh huong 0 dong nhung API van bao thanh cong binh
 * thuong (Nhat ky quan tri ghi nham "da cap nhat" cho 1 tai khoan khong co that). Goi ham nay
 * o dau moi thao tac quan tri theo userId de bao loi ro rang thay vi "thanh cong" gia. */
async function assertUserExists(userId) {
  const pool = await getPool();
  const result = await pool.request().input('userId', sql.Int, userId).query('SELECT 1 FROM dbo.Users WHERE UserID = @userId');
  if (!result.recordset.length) {
    throw badRequest('Khong tim thay tai khoan nay (co the da bi xoa hoac id khong dung)');
  }
}

/**
 * Tao 1 tai khoan MOI tren dbo.Users - CHI ghi 6 cot app nay hieu (giong het cach
 * scripts/create-admin.js da lam tu truoc), de trong cac cot rieng cua he thong Core
 * (PositionCode_Name, DepartmentCode_Name, DSMART) vi app nay quan ly phan quyen doc lap,
 * khong phu thuoc cau truc/quy uoc cua he thong khac dung chung bang Users.
 */
async function createUser({ username, password, fullName, locationsGroup, locationsDetail, role, email, phone }, createdBy) {
  const trimmedUsername = String(username || '').trim();
  if (!trimmedUsername) throw badRequest('Thieu ten dang nhap');
  // M6: truoc day chi kiem tra do dai (>=8 ky tu) luc TAO tai khoan moi, trong khi dat lai mat
  // khau cho tai khoan da co (updateProfile -> passwordPolicyService.adminResetPassword) da ap
  // dung day du (chu+so+ky tu dac biet). Dung CHUNG 1 chinh sach cho ca 2 duong, tranh tao ra 1
  // tai khoan moi voi mat khau yeu hon muc chap nhan duoc khi sua sau nay.
  passwordPolicyService.assertComplexity(password);
  if (!fullName || !String(fullName).trim()) throw badRequest('Thieu ho ten');

  const pool = await getPool();
  const existing = await pool
    .request()
    .input('username', sql.NVarChar(100), trimmedUsername)
    .query('SELECT UserID FROM dbo.Users WHERE Username = @username');
  if (existing.recordset.length) {
    throw badRequest(`Ten dang nhap "${trimmedUsername}" da ton tai`);
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const status = Number(role) === 1 ? 1 : 0;

  const result = await pool
    .request()
    .input('username', sql.NVarChar(100), trimmedUsername)
    .input('password', sql.NVarChar(200), passwordHash)
    .input('fullName', sql.NVarChar(200), String(fullName).trim())
    .input('locationsGroup', sql.NVarChar(20), locationsGroup || null)
    .input('locationsDetail', sql.NVarChar(20), locationsDetail || null)
    .input('status', sql.BigInt, status)
    .query(`
      INSERT INTO dbo.Users (Username, Password, FullName, Locations_Group, Locations_Detail, status)
      OUTPUT INSERTED.UserID
      VALUES (@username, @password, @fullName, @locationsGroup, @locationsDetail, @status)
    `);

  const userId = result.recordset[0].UserID;
  // Ghi ro quyen mac dinh ngay tu dau (thay vi de "chua co dong nao" ngam dinh) de admin thay
  // duoc ngay va sua neu can - chi co y nghia voi nhan vien, admin luon full quyen.
  if (status === 0) {
    await permissionService.createDefaultPermissions(userId, createdBy);
  }
  // v3.100 (theo yeu cau nguoi dung): Email/So dien thoai (sql/046, deu TUY CHON) - ghi cho CA
  // nhan vien LAN quan tri (khac voi createDefaultPermissions o tren, chi co y nghia voi nhan
  // vien) vi day la thong tin lien he don thuan, khong phai quyen tinh nang.
  if (email || phone) {
    await permissionService.setContactInfo(userId, { email, phone }, createdBy);
  }

  return { userId, username: trimmedUsername };
}

/** Gan/doi diem tieu cua 1 tai khoan DA CO SAN - chi ghi cot Locations_Detail (co san tren
 * Users, dung chung voi Core) bang LocationCode da tra tu Don vi thu hoi da chon (xem
 * redemptionUnitService.js#getLocationCodeById) - khong go tay ma nua, tranh sai/thieu khien
 * tai khoan khong duoc tinh vao dung bao cao cua diem/cong ty minh phu trach. */
async function updateLocation(userId, locationsDetail) {
  const pool = await getPool();
  await pool
    .request()
    .input('userId', sql.Int, userId)
    .input('locationsDetail', sql.NVarChar(20), locationsDetail || null)
    .query('UPDATE dbo.Users SET Locations_Detail = @locationsDetail WHERE UserID = @userId');
  sessionRevalidation.invalidate(userId); // co hieu luc ngay voi phien dang mo, xem middleware/auth.js
}

/** Sua ho ten va/hoac dat lai mat khau cho 1 tai khoan DA CO SAN (nut "Sua" o man hinh Tai
 * khoan). password de trong/khong truyen = giu nguyen mat khau cu. */
async function updateProfile(userId, { fullName, password }) {
  const trimmedFullName = fullName != null ? String(fullName).trim() : null;
  if (trimmedFullName !== null && !trimmedFullName) throw badRequest('Ho ten khong duoc de trong');

  const pool = await getPool();
  if (trimmedFullName !== null) {
    await pool
      .request()
      .input('userId', sql.Int, userId)
      .input('fullName', sql.NVarChar(200), trimmedFullName)
      .query('UPDATE dbo.Users SET FullName = @fullName WHERE UserID = @userId');
  }

  if (password) {
    await passwordPolicyService.adminResetPassword(userId, password);
  }
}

module.exports = { createUser, updateLocation, updateProfile, assertUserExists };

const { sql, getPool } = require('../config/db');

// Luu y: schema goc khong co cot lien ket truc tiep giua Locations_Group va
// Locations_Detail (VOUCHER_SYNC luu ca 2 ma nhu 2 truong doc lap). Neu can
// loc chi tiet theo nhom, bo sung cot GroupId vao Locations_Detail hoac dung
// bang RedemptionUnits (xem sql/001_create_redemption_units.sql).

async function listGroups() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT id, LocationType, LTRIM(RTRIM(LocationName)) AS LocationName, Status
    FROM dbo.Locations_Group
    WHERE Status = 1 OR Status IS NULL
    ORDER BY LocationName
  `);
  return result.recordset;
}

async function listDetails() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      d.id,
      d.LocationType,
      LTRIM(RTRIM(d.LocationCode)) AS LocationCode,
      LTRIM(RTRIM(d.LocationName)) AS LocationName,
      d.Status
    FROM dbo.Locations_Detail d
    WHERE (d.Status = 1 OR d.Status IS NULL)
    ORDER BY d.LocationName
  `);
  return result.recordset;
}

// Locations_Detail.LocationType: cot NOT NULL ke thua tu phan mem cu (nchar(10)), gia tri hien
// co trong du lieu cu la cac so nho (1,2,3...) khong co y nghia ro rang va app nay khong doc/loc
// theo cot nay o bat ky dau - dat 1 gia tri co dinh cho moi dia diem tao moi qua app, KHONG dong
// tac dong gi den du lieu cu.
const NEW_LOCATION_TYPE = '1';

/** Theo yeu cau nguoi dung: khong duoc tao/doi 2 dia diem CUNG TEN - kiem tra voi TOAN BO du
 * lieu hien co (ke ca du lieu cu). excludeId dung khi sua 1 dia diem co san (bo qua chinh no). */
async function assertLocationNameNotDuplicate(pool, locationName, excludeId) {
  const request = pool.request().input('locationName', sql.NChar(250), locationName);
  let query = 'SELECT 1 FROM dbo.Locations_Detail WHERE LTRIM(RTRIM(LocationName)) = LTRIM(RTRIM(@locationName))';
  if (excludeId) {
    request.input('excludeId', sql.Int, excludeId);
    query += ' AND id <> @excludeId';
  }
  const result = await request.query(query);
  if (result.recordset.length) {
    const err = new Error('LocationName da ton tai');
    err.statusCode = 409;
    err.publicMessage = `Dia diem "${locationName}" da ton tai, vui long dat ten khac hoac chon dia diem co san trong danh sach.`;
    throw err;
  }
}

/**
 * Tao moi 1 dia diem (1 dong Locations_Detail) - dung khi diem tieu/cua hang CHUA TUNG ton tai
 * trong du lieu cu, khong co san de chon trong dropdown "Dia diem" (listDetails() o tren chi
 * liet ke du lieu DA CO, khong tao moi duoc). Theo yeu cau nguoi dung: KHONG dong den du lieu
 * Locations_Detail cu da co san (van giu nguyen ma trung neu co) - chi dam bao dia diem MOI tao
 * qua app nay co 1 LocationCode rieng, khong trung voi bat ky dong nao khac (cu lan moi).
 *
 * LocationCode (nvarchar(10), NOT NULL) duoc dat BANG id noi bo (cot IDENTITY, Luon duy nhat
 * tuyet doi) - vi id chi biet duoc SAU KHI insert, lam 2 buoc: insert truoc voi 1 gia tri tam,
 * roi UPDATE lai dung id ngay sau do (2 cau lenh noi tiep, du cho 1 thao tac quan tri hiem khi
 * xay ra dong thoi).
 */
async function createDetail(locationName) {
  const pool = await getPool();

  await assertLocationNameNotDuplicate(pool, locationName);

  const insertResult = await pool
    .request()
    .input('locationType', sql.NChar(10), NEW_LOCATION_TYPE)
    .input('locationName', sql.NChar(250), locationName)
    .query(`
      INSERT INTO dbo.Locations_Detail (LocationType, LocationCode, LocationName, Status)
      OUTPUT INSERTED.id
      VALUES (@locationType, N'0', @locationName, 1)
    `);
  const newId = insertResult.recordset[0].id;

  const newCode = String(newId);
  await pool
    .request()
    .input('id', sql.Int, newId)
    .input('locationCode', sql.NVarChar(10), newCode)
    .query('UPDATE dbo.Locations_Detail SET LocationCode = @locationCode WHERE id = @id');

  return { id: newId, locationCode: newCode };
}

/** Sua ten 1 dia diem co san (sua loi go tay, vd dia diem vua tao sai chinh ta) - ap dung cho
 * MOI dong Locations_Detail (ca cu lan moi tao qua app), chi doi cot LocationName, khong dong
 * gi den LocationCode/LocationType. */
async function updateDetailName(id, locationName) {
  const pool = await getPool();

  const existing = await pool.request().input('id', sql.Int, id).query('SELECT 1 FROM dbo.Locations_Detail WHERE id = @id');
  if (!existing.recordset.length) {
    const err = new Error('Locations_Detail id khong ton tai');
    err.statusCode = 404;
    err.publicMessage = 'Khong tim thay dia diem nay, co the da bi xoa';
    throw err;
  }

  await assertLocationNameNotDuplicate(pool, locationName, id);

  await pool
    .request()
    .input('id', sql.Int, id)
    .input('locationName', sql.NChar(250), locationName)
    .query('UPDATE dbo.Locations_Detail SET LocationName = @locationName WHERE id = @id');
}

/**
 * Tra ten dia diem theo ma (LocationCode) - dung de dien VOUCHER_SYNC.Location_DetailName
 * luc thu hoi (xem voucherService.js). Locations_Detail.LocationCode co du lieu ro rang de
 * doi chieu (khac Locations_Group - khong co cot ma nen KHONG the tra ten nhom tuong tu,
 * xem ghi chu dau file).
 */
async function getDetailNameByCode(code) {
  if (!code) return null;
  const pool = await getPool();
  const result = await pool
    .request()
    .input('code', sql.NVarChar(20), code)
    .query(`
      SELECT TOP 1 LTRIM(RTRIM(LocationName)) AS LocationName
      FROM dbo.Locations_Detail
      WHERE LTRIM(RTRIM(LocationCode)) = @code
    `);
  return result.recordset[0]?.LocationName || null;
}

/**
 * sql/054 (theo yeu cau nguoi dung): tra { groupId, groupName } de dien VOUCHER_SYNC.Locations_Group/
 * Location_GroupName luc thu hoi - di qua chuoi Diem tieu (code) -> Don vi thu hoi -> Cong ty ->
 * Locations_Group (qua RedemptionCompanies.LocationsGroupId, admin tu gan o man "Don vi thu hoi").
 * groupId = chinh Locations_Group.id (so, dung lam Locations_Group tren VOUCHER_SYNC), groupName =
 * cot LocationType (KHONG phai LocationName - xem ghi chu chi tiet trong migration, da doi chieu
 * thuc te voi du lieu cu: Locations_Group.id=13/LocationType='GomChuDau' khop dung voi
 * VOUCHER_SYNC.Locations_Group=13/Location_GroupName='GomChuDau' cua he thong cu).
 *
 * Tra null neu THIEU BAT KY mat xich nao (diem tieu chua gan Don vi thu hoi/Cong ty, hoac Cong ty
 * chua duoc admin gan LocationsGroupId) - giu nguyen hanh vi cu (2 cot do van NULL) cho den khi
 * admin chu dong gan du, khong tu doan sai.
 */
async function getGroupInfoByLocationCode(code) {
  if (!code) return null;
  const pool = await getPool();
  const result = await pool
    .request()
    .input('code', sql.NVarChar(20), code)
    .query(`
      SELECT lg.id AS GroupId, LTRIM(RTRIM(lg.LocationType)) AS GroupName
      FROM dbo.Locations_Detail ld
      INNER JOIN dbo.RedemptionUnits ru ON ru.LocationDetailId = ld.id
      INNER JOIN dbo.RedemptionCompanies rc ON rc.Id = ru.CompanyId
      INNER JOIN dbo.Locations_Group lg ON lg.id = rc.LocationsGroupId
      WHERE LTRIM(RTRIM(ld.LocationCode)) = @code
    `);
  const row = result.recordset[0];
  return row ? { groupId: row.GroupId, groupName: row.GroupName } : null;
}

/**
 * Tra Cong ty (Id/Ten) theo ma Diem tieu, qua chuoi Diem tieu -> Don vi thu hoi -> Cong ty - DUNG
 * o buoc LocationsGroupId (khac getGroupInfoByLocationCode() o tren), vi can biet CHI RIENG viec
 * tai khoan co thuoc cong ty nao hay chua (de chan quet - theo yeu cau nguoi dung), khong lien
 * quan gi toi viec cong ty do da duoc gan "Nhom dia diem" de dong bo DSmart hay chua.
 *
 * Tra null neu Diem tieu chua gan Don vi thu hoi/Cong ty nao (tai khoan "chua duoc gan cong ty").
 */
async function getCompanyByLocationCode(code) {
  if (!code) return null;
  const pool = await getPool();
  const result = await pool
    .request()
    .input('code', sql.NVarChar(20), code)
    .query(`
      SELECT rc.Id AS CompanyId, rc.CompanyName
      FROM dbo.Locations_Detail ld
      INNER JOIN dbo.RedemptionUnits ru ON ru.LocationDetailId = ld.id
      INNER JOIN dbo.RedemptionCompanies rc ON rc.Id = ru.CompanyId
      WHERE LTRIM(RTRIM(ld.LocationCode)) = @code
    `);
  const row = result.recordset[0];
  return row ? { companyId: row.CompanyId, companyName: row.CompanyName } : null;
}

module.exports = {
  listGroups,
  listDetails,
  createDetail,
  updateDetailName,
  getDetailNameByCode,
  getGroupInfoByLocationCode,
  getCompanyByLocationCode,
};

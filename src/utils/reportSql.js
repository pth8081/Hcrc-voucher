const { sql } = require('../config/db');

/**
 * Cac doan SQL dung CHUNG cho moi bao cao doc tu VOUCHER_SYNC (alias `vs`) - truoc v4.27 moi service
 * tu chep 1 ban rieng.
 *
 * ld/ru: Diem tieu theo ma dia diem. 1 LocationCode co the trung nhieu dong (Locations_Detail dung
 * chung voi Core) - uu tien dong DA gan Don vi thu hoi, tranh hien nham "chua gan cong ty" (M8).
 * vrc: thong tin app ghi them luc thu hoi (he thong voucher, han dung, CONG TY tai thoi diem do).
 *   LEFT JOIN de khong mat giao dich cu/cua he thong khac.
 * rc: cong ty DA CHOT luc thu hoi (sql/055); chi khi khong co moi dung gan ket hien tai cua diem. Nho
 *   vay chuyen 1 diem sang cong ty khac khong lam doanh thu cu chuyen theo.
 */
const REPORT_JOINS = `
  LEFT JOIN (
    SELECT id, LTRIM(RTRIM(LocationCode)) AS LocationCode,
      ROW_NUMBER() OVER (
        PARTITION BY LTRIM(RTRIM(LocationCode))
        ORDER BY CASE WHEN EXISTS (SELECT 1 FROM dbo.RedemptionUnits ru0 WHERE ru0.LocationDetailId = d.id) THEN 0 ELSE 1 END, id
      ) AS rn
    FROM dbo.Locations_Detail d
  ) ld ON ld.LocationCode = LTRIM(RTRIM(vs.Locations_Detail)) AND ld.rn = 1
  LEFT JOIN dbo.RedemptionUnits ru ON ru.LocationDetailId = ld.id
  LEFT JOIN dbo.VoucherRedemptionConnections vrc ON vrc.TransNum = vs.TRANS_NUM
  LEFT JOIN dbo.RedemptionCompanies rc ON rc.Id = COALESCE(vrc.CompanyId, ru.CompanyId)
`;

const COMPANY_ID_SQL = 'COALESCE(vrc.CompanyId, ru.CompanyId)';
// rc truoc de cong ty doi ten thi hien ten moi; vrc.CompanyName de con ten khi cong ty da bi xoa.
const COMPANY_NAME_SQL = 'COALESCE(rc.CompanyName, vrc.CompanyName)';

/**
 * Gioi han du lieu theo pham vi duoc xem (ket qua reportAccessService.resolveVisibleLocationCodes()):
 * codes = null -> xem het. Nguoc lai chi xem giao dich tai cac diem cua chinh minh (ownCodes) HOAC
 * thuoc cac cong ty duoc xem (companyIds, theo cong ty LUC THU HOI) - khong suy tu diem hien tai, neu
 * khong chuyen diem la cong ty moi thay duoc doanh thu cu cua cong ty cu, con cong ty cu mat du lieu.
 */
function buildVisibilityFilter(request, visibility) {
  if (visibility.codes === null) return '';
  const conditions = [];
  if (visibility.ownCodes.length) {
    const names = visibility.ownCodes.map((code, i) => {
      request.input(`ownCode${i}`, sql.NVarChar(100), code);
      return `@ownCode${i}`;
    });
    conditions.push(`LTRIM(RTRIM(vs.Locations_Detail)) IN (${names.join(', ')})`);
  }
  if (visibility.companyIds.length) {
    const names = visibility.companyIds.map((id, i) => {
      request.input(`visibleCompany${i}`, sql.Int, id);
      return `@visibleCompany${i}`;
    });
    conditions.push(`${COMPANY_ID_SQL} IN (${names.join(', ')})`);
  }
  return conditions.length ? ` AND (${conditions.join(' OR ')})` : ' AND 1 = 0';
}

module.exports = { REPORT_JOINS, COMPANY_ID_SQL, COMPANY_NAME_SQL, buildVisibilityFilter };

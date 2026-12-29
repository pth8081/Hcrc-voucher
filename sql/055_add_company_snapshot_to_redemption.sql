-- =====================================================================
-- 055_add_company_snapshot_to_redemption.sql
-- Theo yeu cau nguoi dung (ra soat nghiep vu, muc B1): luu CO DINH cong ty TAI THOI DIEM thu hoi.
-- Truoc day bao cao tinh cong ty theo gan ket HIEN TAI cua diem tieu (Diem tieu -> Cong ty), nen
-- chuyen 1 diem sang cong ty khac la toan bo doanh thu CU cua diem do cung chuyen theo.
--
-- Them vao bang app tu tao VoucherRedemptionConnections (khoa theo TRANS_NUM, da JOIN san trong moi
-- bao cao) - KHONG dung den VOUCHER_SYNC (bang dung chung voi Core). NULL = giao dich khong co thong
-- tin nay (he thong khac ghi, hoac luc thu hoi chua gan cong ty) -> bao cao dung gan ket hien tai.
--
-- Du lieu CU: chot theo gan ket hien tai (thong tin dung nhat con lai) de tu nay ve sau khong doi nua.
-- CHI chay 1 LAN cung luc tao cot: scripts/migrate.js chay lai moi file moi lan trien khai, neu de rieng
-- buoc nay thi lan sau se chot nham cac dong co chu dich de NULL.
-- =====================================================================
SET XACT_ABORT ON;
IF COL_LENGTH('dbo.VoucherRedemptionConnections', 'CompanyId') IS NULL
BEGIN
    BEGIN TRANSACTION;

    ALTER TABLE dbo.VoucherRedemptionConnections ADD CompanyId INT NULL, CompanyName NVARCHAR(300) NULL;

    -- Giao dich cua app truoc khi co bang nay (sql/027): tao dong, khong biet he thong voucher nao.
    EXEC('
        INSERT INTO dbo.VoucherRedemptionConnections (TransNum)
        SELECT DISTINCT vs.TRANS_NUM
        FROM dbo.VOUCHER_SYNC vs
        WHERE vs.Computer_name = ''PARTNER_REDEMPTION_APP'' AND vs.TRANS_NUM IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM dbo.VoucherRedemptionConnections c WHERE c.TransNum = vs.TRANS_NUM);

        UPDATE c SET c.CompanyId = rc.Id, c.CompanyName = rc.CompanyName
        FROM dbo.VoucherRedemptionConnections c
        INNER JOIN dbo.VOUCHER_SYNC vs ON vs.TRANS_NUM = c.TransNum
        INNER JOIN (
            SELECT LTRIM(RTRIM(d.LocationCode)) AS LocationCode, ru.CompanyId,
                   ROW_NUMBER() OVER (PARTITION BY LTRIM(RTRIM(d.LocationCode)) ORDER BY d.id) AS rn
            FROM dbo.Locations_Detail d
            INNER JOIN dbo.RedemptionUnits ru ON ru.LocationDetailId = d.id
        ) m ON m.LocationCode = LTRIM(RTRIM(vs.Locations_Detail)) AND m.rn = 1
        INNER JOIN dbo.RedemptionCompanies rc ON rc.Id = m.CompanyId;

        CREATE INDEX IX_VoucherRedemptionConnections_CompanyId ON dbo.VoucherRedemptionConnections (CompanyId);
    ');

    COMMIT TRANSACTION;
END
GO

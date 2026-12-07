-- =====================================================================
-- 054_add_locations_group_to_company.sql
-- Theo yeu cau nguoi dung: he thong voucher cu tung dien VOUCHER_SYNC.Locations_Group/
-- Location_GroupName (nhom dia diem/ten nhom - vd "1"/"Hafasco") de dong bo sang 1 database trung
-- gian cho doi tac lay du lieu - app nay truoc ban nay CHUA dien 2 cot do (luon NULL, vi lay tu
-- Users.Locations_Group - 1 truong chua tung co o man "Tai khoan" de nhap, nen luon rong).
--
-- Dieu tra thuc te (cung nguoi dung doi chieu qua SSMS) xac nhan: VOUCHER_SYNC.Locations_Group
-- (so) CHINH LA dbo.Locations_Group.id, va Location_GroupName xua nay lay tu cot LocationType (KHONG
-- phai LocationName) cua chinh dong do - nhung dbo.Locations_Group la bang CU, DOC LAP, khong tu
-- dong co du moi Cong ty tao qua app nay (vd "QLKS" chua co san) va KHONG co cach tu dong doi chieu
-- 1 Cong ty cua app voi 1 dong trong bang do (ten khong khop may moc duoc, vd FUJIMART <-> "Fuji").
--
-- Them cot TUY CHON nay de ADMIN TU GAN (khong tu dong doan) Cong ty nao tuong ung dong nao trong
-- Locations_Group - xem units.html (man "Don vi thu hoi") + locationService.js#getGroupInfoByLocationCode.
-- NULL = Cong ty nay KHONG can dong bo qua co che Locations_Group (giu nguyen hanh vi cu, VOUCHER_SYNC
-- van ghi NULL cho 2 cot do nhu truoc).
-- =====================================================================
IF NOT EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('dbo.RedemptionCompanies') AND name = 'LocationsGroupId'
)
BEGIN
    ALTER TABLE dbo.RedemptionCompanies ADD LocationsGroupId INT NULL;
END
GO

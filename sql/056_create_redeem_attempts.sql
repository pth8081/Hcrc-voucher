-- =====================================================================
-- 056_create_redeem_attempts.sql
-- Theo yeu cau nguoi dung (B2, v4.29): KHONG ghi nhan thu hoi khi Core chua xac nhan. Mat ket noi
-- dung luc gui lenh tru thi app KHONG biet Core da tru hay chua - bang nay nho lai lan gui do, de:
--  - Thu ngan bam "Thu lai" ma Core bao "da dung" thi biet la CHINH lan truoc da tru, ghi nhan duoc
--    (khong tu choi oan khach).
--  - Khong ai bam lai thi job nen hoi Core, neu da tru thi bao quan tri.
-- Status: PENDING (chua ro) / RECORDED (da ghi VOUCHER_SYNC) / CLEARED (Core chua tru) /
--         CHARGED (Core da tru, app chua ghi - can nguoi xu ly).
-- =====================================================================
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'VoucherRedeemAttempts')
BEGIN
    CREATE TABLE dbo.VoucherRedeemAttempts (
        Id INT IDENTITY(1,1) PRIMARY KEY,
        TransNum CHAR(18) NOT NULL,
        VoucherCode NVARCHAR(24) NOT NULL,   -- ma quet (co the co tien to "C")
        SyncCode NVARCHAR(24) NOT NULL,      -- ma ghi vao VOUCHER_SYNC
        ConnectionId INT NULL,
        ConnectionName NVARCHAR(100) NULL,
        UserId INT NOT NULL,
        UserName NVARCHAR(100) NULL,
        LocationCode NVARCHAR(100) NULL,
        ValueAmt NUMERIC(18, 2) NULL,
        ExpiryDate DATETIME NULL,
        Status NVARCHAR(10) NOT NULL DEFAULT 'PENDING',
        ErrorMessage NVARCHAR(500) NULL,
        CreatedDate DATETIME NOT NULL DEFAULT GETDATE(),
        ResolvedDate DATETIME NULL
    );
    CREATE INDEX IX_VoucherRedeemAttempts_SyncCode ON dbo.VoucherRedeemAttempts (SyncCode, CreatedDate);
    CREATE INDEX IX_VoucherRedeemAttempts_Status ON dbo.VoucherRedeemAttempts (Status, CreatedDate);
END
GO

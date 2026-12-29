/**
 * Chan xuat Excel khi du lieu vuot gioi han (v4.26). Truoc day file bi CAT am tham o dong thu
 * `maxRows` nen tong tien thieu ma khong ai biet. Noi goi phai truy van `maxRows + 1` dong.
 */
function assertWithinExportLimit(rowCount, maxRows) {
  if (rowCount <= maxRows) return;
  const err = new Error(`Vuot gioi han xuat Excel ${maxRows} dong`);
  err.statusCode = 400;
  err.publicMessage = `Dữ liệu vượt quá ${maxRows.toLocaleString('vi-VN')} dòng cho 1 lần xuất Excel - vui lòng chọn khoảng ngày hẹp hơn hoặc lọc theo công ty/điểm.`;
  throw err;
}

module.exports = { assertWithinExportLimit };

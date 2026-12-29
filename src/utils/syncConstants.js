// Ten tien trinh dung xuyen suot khi ghi log he thong (Voucher_Exelogs.pro_name),
// dung chung giua voucherService (lan dau tien) va syncRetryService (cac lan thu lai).
const SYNC_PROC_NAME = 'VoucherRedeemSync';

// So lan Core TU CHOI (co phan hoi ro rang) truoc khi job ngung tu thu va cho nguoi xu ly.
const MAX_REJECTED_ATTEMPTS = Number(process.env.SYNC_RETRY_MAX_ATTEMPTS) || 20;

// Dau thong bao log cua cac lan that bai do KET NOI/ha tang. Cac lan nay KHONG tinh vao gioi han o
// tren (v4.26): truoc day Core bao tri qua ~100 phut (20 lan x 5 phut) la job bo cuoc vinh vien,
// Core khong bao gio biet voucher da tieu -> tieu lai duoc o quay sieu thi. Giu nguyen dung chuoi cu
// de cac ban ghi da bi bo quen truoc ban nay cung tu dong duoc thu lai.
const INFRA_MESSAGE_PREFIX = 'Khong ket noi duoc Core API';

// Dem so lan Core tu choi cua dong VOUCHER_SYNC alias `v` - can input @proName.
const REJECTED_ATTEMPTS_SQL = `(
  SELECT COUNT(*) FROM dbo.Voucher_Exelogs e
  WHERE e.pro_name = @proName AND e.p_key = v.TRANS_NUM AND e.p_tatus = 'FAILED'
    AND e.Messenger NOT LIKE '${INFRA_MESSAGE_PREFIX}%'
)`;

module.exports = { SYNC_PROC_NAME, MAX_REJECTED_ATTEMPTS, INFRA_MESSAGE_PREFIX, REJECTED_ATTEMPTS_SQL };

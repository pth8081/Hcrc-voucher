const { sql, getPool } = require('../config/db');
const coreVoucherService = require('./coreVoucherService');
const systemLogService = require('./systemLogService');
const locationService = require('./locationService');
const userVoucherSystemService = require('./userVoucherSystemService');
const apiConnectionService = require('./apiConnectionService');
const criticalAlertService = require('./criticalAlertService');
const redeemAttemptService = require('./redeemAttemptService');
const logger = require('../utils/logger');
const { generateTransNum } = require('../utils/transNum');
const guessGuard = require('../utils/guessGuard');
const redeemRateLimit = require('../utils/redeemRateLimit');
const { SYNC_PROC_NAME } = require('../utils/syncConstants');

const { VOUCHER_STATUS } = coreVoucherService;

/**
 * Chan quet/thu hoi neu tai khoan CHUA duoc gan vao cong ty nao (qua chuoi Diem tieu -> Don vi
 * thu hoi -> Cong ty) - theo yeu cau nguoi dung: nhung giao dich tu tai khoan "mo coi" nhu vay
 * khong xac dinh duoc Cong ty/Nhom dia diem khi bao cao/dong bo cho doi tac. Goi o CA 3 diem vao
 * (check/redeem/redeem batch) - khong chi chan tren giao dien, vi client co the goi thang API.
 *
 * Quan tri (role=1) chua gan diem: van KIEM TRA ma duoc de ho tro/tra cuu, nhung KHONG thu hoi duoc
 * (v4.28, theo yeu cau nguoi dung - truoc day duoc mien ca 2, tao ra giao dich trong diem).
 */
async function assertUserHasCompany(user, { checkOnly = false } = {}) {
  const isAdmin = Number(user.role) === 1;
  if (isAdmin && checkOnly) return;
  const company = await locationService.getCompanyByLocationCode(user.locationsDetail);
  if (!company) {
    const err = new Error('Tai khoan chua duoc gan vao cong ty nao');
    err.statusCode = 403;
    err.publicMessage = isAdmin
      ? 'Tài khoản quản trị chưa gán điểm tiêu chỉ kiểm tra được voucher, không thu hồi được. Muốn thu hồi, hãy gán điểm tiêu cho tài khoản này ở màn "Tài khoản".'
      : 'Tài khoản của bạn chưa được gán vào công ty nào - vui lòng liên hệ quản trị viên để được bổ sung thông tin trước khi sử dụng chức năng quét voucher.';
    throw err;
  }
}

/**
 * Doi chieu `connectionId` nguoi dung gui len (co the de trong) voi danh sach he thong voucher
 * TAI KHOAN DO duoc phep dung (xem userVoucherSystemService.js) - BAT BUOC kiem tra lai o server,
 * khong the chi dua vao o chon tren man hinh Quet voucher (client co the bi sua/bo qua). Tra ve
 * connectionId THAT SU se dung (co the khac voi gia tri nguoi dung gui, neu ho chi duoc dung
 * dung 1 he thong va khong gui gi ca).
 */
async function resolveAllowedConnectionId(userId, requestedConnectionId) {
  const allowedRaw = await userVoucherSystemService.getAllowedConnectionIds(userId);
  if (allowedRaw === null) return requestedConnectionId; // khong gioi han - giu nguyen lua chon (hoac null = dung ket noi active mac dinh)

  // M15: "Khac" (UNTAGGED_CONNECTION_ID) chi co y nghia khi XEM BAO CAO (danh dau duoc phep
  // thay du lieu cu), KHONG phai 1 he thong that co the chon de quet/thu hoi - loai bo truoc khi
  // ap dung logic chon ket noi o day, tranh truong hop 1 tai khoan CHI duoc tick "Khac" (khong
  // tick he thong that nao) bi coi la "chi co dung 1 lua chon" roi tu dong dung ConnectionId=0
  // de goi Core (se loi "khong tim thay he thong" vi khong co ket noi that nao mang Id nay).
  const allowed = allowedRaw.filter((id) => id !== userVoucherSystemService.UNTAGGED_CONNECTION_ID);

  if (!allowed.length) {
    const err = new Error('Tai khoan chua duoc cap quyen dung he thong voucher nao');
    err.statusCode = 403;
    err.publicMessage = 'Tai khoan cua ban chua duoc cap quyen su dung he thong voucher nao, vui long lien he quan tri vien.';
    throw err;
  }
  if (requestedConnectionId) {
    if (!allowed.includes(Number(requestedConnectionId))) {
      const err = new Error('Khong co quyen dung he thong voucher nay');
      err.statusCode = 403;
      err.publicMessage = 'Tai khoan cua ban khong co quyen su dung he thong voucher da chon.';
      throw err;
    }
    return requestedConnectionId;
  }
  if (allowed.length === 1) return allowed[0];
  const err = new Error('Can chon ro he thong voucher');
  err.statusCode = 400;
  err.publicMessage = 'Tai khoan cua ban duoc dung nhieu he thong voucher - vui long chon ro he thong truoc khi quet.';
  throw err;
}

/**
 * Kiem tra ma voucher co bi CHAN boi cau hinh loc tien to cua ket noi (connectionId, hoac ket noi
 * active neu connectionId rong) hay khong - 2 che do loai tru nhau (xem apiConnectionService.js):
 * EXCLUDE (blacklist, mac dinh) - chan ma trung 1 trong cac tien to BI LOAI TRU; INCLUDE
 * (whitelist) - chan ma KHONG trung bat ky tien to nao trong danh sach DUOC CHAP NHAN. So khop
 * CHINH XAC tung ky tu bang voucherCode.startsWith(), KHONG phai gan dung/khong phan biet hoa
 * thuong. Tra ve null neu khong bi chan (duoc quet/thu hoi binh thuong), hoac thong tin ly do chan
 * - dung de tu choi NGAY truoc khi goi Core API, xem checkVoucher()/redeemVoucher() ben duoi.
 */
async function checkPrefixFilter(connectionId, voucherCode) {
  const config = await apiConnectionService.getPrefixFilterConfig(connectionId);
  const blocked = apiConnectionService.matchPrefixFilter(config, voucherCode);
  if (!blocked) return null;
  return { ...blocked, connectionName: config.connectionName };
}

/** Dong log mo ta ly do bi chan (dung chung cho checkVoucher/redeemOneVoucher) - xem checkPrefixFilter(). */
function describePrefixFilterBlock(blocked) {
  const connName = blocked.connectionName || '';
  if (blocked.mode === 'INCLUDE') {
    return `Ma khong trung tien to nao duoc chap nhan theo cau hinh he thong "${connName}" (danh sach chap nhan: "${blocked.allowedPrefixes.join(', ')}"), khong goi Core API`;
  }
  return `Ma bi loai tru theo cau hinh he thong "${connName}" (trung tien to "${blocked.matchedPrefix}"), khong goi Core API`;
}

/**
 * Dot ra soat sau phat hien (bao cao nguoi dung: quet that bao "Da xay ra loi he thong" chung
 * chung, KHONG goi duoc toi Core (khong co dong nao trong log goi Core) VA KHONG ghi duoc vao
 * Nhat ky he thong (khong co dong nao trong VoucherScanLogs) - nghia la loi xay ra o 1 trong cac
 * buoc CHUAN BI truoc khi goi Core (vd truy van CSDL that bai do thieu migration/sai schema...),
 * nhung cac buoc nay truoc day KHONG gan publicMessage khi gap loi CHUA duoc phan loai, nen roi
 * thang vao nhanh 500 chung chung cua errorHandler.js - nguoi dung (va ca admin, neu khong co
 * quyen xem log server/console) khong co cach nao biet LOI GI de bao cho dung huong.
 *
 * Boc MOI buoc chuan bi (truoc khi goi Core) bang ham nay: gan publicMessage neu loi CHUA duoc
 * phan loai tu truoc (vd loi nghiep vu nhu "chua duoc cap quyen he thong nao" da tu gan san
 * publicMessage roi, KHONG bi ghi de o day) - de toast hien thi dung nguyen nhan that (ten loi
 * CSDL, cau truy van nao that bai...) thay vi chi "Da xay ra loi he thong".
 */
async function withDiagnostic(stepLabel, fn) {
  try {
    return await fn();
  } catch (err) {
    if (!err.publicMessage) {
      err.publicMessage = `Loi o buoc chuan bi "${stepLabel}" (truoc khi goi Core API, chua tieu thu ma voucher): ${err.message}`;
    }
    throw err;
  }
}

/**
 * M18: khoa THEO TAI KHOAN (userId) - dam bao 1 tai khoan CHI co DUNG 1 luot quet/thu hoi dang
 * xu ly tai 1 thoi diem; request thu 2 cho CUNG tai khoan nay (vd dang nhap dong thoi tren 2
 * thiet bi/tab, quet 2 ma KHAC NHAU gan nhu cung luc) bi TU CHOI NGAY (@LockTimeout=0, khong xep
 * hang cho) thay vi xu ly song song.
 *
 * KHAC voi khoa theo ma voucher (sp_getapplock rieng trong redeemAndInsertGuarded, @LockTimeout
 * =15000 - XEP HANG cho toi 15s, muc dich tranh 2 NGUOI khac nhau trung 1 ma): khoa nay muc dich
 * khac han - phat hien 1 TAI KHOAN dang bi dung sai quy trinh (nhieu noi dung chung 1 tai khoan
 * quet dong thoi), nen tu choi THANG thay vi cho.
 *
 * Dung 1 transaction RIENG CHI de giu khoa (@LockOwner='Transaction' tu dong nha khi commit/
 * rollback, AN TOAN voi connection pool - khac han @LockOwner='Session' se "ro ri" khoa sang
 * request khac lo dung lai connection vua tra ve pool) - HOAN TOAN doc lap voi cac
 * truy van/transaction KHAC ben trong `fn()` (vd transaction rieng cua redeemAndInsertGuarded),
 * chi bao ngoai ve THOI GIAN chay, khong lien quan gi ve du lieu.
 */
async function withUserScanLock(userId, fn) {
  const pool = await getPool();
  const lockTx = new sql.Transaction(pool);
  await lockTx.begin();

  const lockResult = await lockTx
    .request()
    .input('resource', sql.NVarChar(255), `user-scan:${userId}`)
    .query(`
      DECLARE @lockResult INT;
      EXEC @lockResult = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = 0;
      SELECT @lockResult AS lockResult;
    `);

  if ((lockResult.recordset[0] || {}).lockResult < 0) {
    await lockTx.rollback();
    const err = new Error(`Tai khoan userId=${userId} dang co 1 luot quet/thu hoi khac chua xu ly xong`);
    err.statusCode = 429;
    err.publicMessage =
      'Tai khoan cua ban dang quet/thu hoi 1 ma khac (co the dang dang nhap dong thoi o thiet bi khac) - vui long doi hoan tat truoc khi quet ma tiep theo.';
    throw err;
  }

  try {
    return await fn();
  } finally {
    try {
      await lockTx.commit();
    } catch (releaseErr) {
      // eslint-disable-next-line no-console
      console.error(`[withUserScanLock] Giai phong khoa that bai cho userId=${userId}: ${releaseErr.message}`);
    }
  }
}

// Mui gio Viet Nam (+7, khong co gio mua he) - dung de tinh "hom nay" doc lap voi mui gio thuc
// te cua may chu dang chay Node (co the la UTC tuy ha tang trien khai).
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Kiem tra DOC LAP (khong phu thuoc Core) xem `expiryDate` Core tra ve da qua han hay chua -
 * thuc te xac nhan Core (he thong D.Smart) KHONG tu chan voucher qua han o truong `status`
 * (status van = UNUSED du expiryDate da o qua khu hang chuc ngay - kiem tra that qua "Test kiem
 * tra" tren voucher that), nen app PHAI tu kiem tra, khong the tin hoan toan vao status.
 *
 * Gia tri Core tra ve luon la 1 thoi diem 00:00:00 kem hau to "Z" (vd "2026-09-29T00:00:00.000Z")
 * nhung THUC CHAT la "ngay het han" tinh theo gio Viet Nam (da doi chieu voi du lieu DB goc,
 * cot DUE_DATE kieu datetime, gio server Core la +07:00) - Core dang serialize SAI (gan "Z" ma
 * khong thuc su quy doi ve UTC that), KHONG phai 1 thoi diem UTC chinh xac. De tranh phu thuoc
 * vao loi quy doi mui gio nay, CHI so sanh cap **NGAY** (bo qua gio/mui gio hoan toan): doc truc
 * tiep Nam/Thang/Ngay UTC co trong chuoi (dung dung con so Core gui, khong quy doi gi them) va
 * so voi "hom nay" tinh theo gio VN (+7) - con dung duoc DEN HET ngay ghi tren expiryDate, qua
 * ngay hom sau moi coi la het han.
 *
 * Tra ve false (CHUA het han / khong chan) neu thieu expiryDate hoac khong doc duoc - AN TOAN
 * THEO HUONG KHONG CHAN NHAM (Core van la nguon xac nhan chinh cho trang thai UNUSED/USED, kiem
 * tra nay chi la 1 lop phong ho THEM, khong thay the).
 */
/**
 * Chuyen 1 gia tri ngay (chuoi tho tu Core, qua mapping do admin tu cau hinh) thanh Date object
 * HOP LE, hoac null neu thieu/khong parse duoc - dung truoc khi ghi vao cot SQL DateTime (vd
 * ExpiryDate o VoucherRedemptionConnections) de tranh truyen 1 Invalid Date lam that bai CA
 * GIAO DICH thu hoi dang trong CUNG 1 transaction chi vi Core tra ve dinh dang ngay la (tinh nang
 * hien thi "Thoi han" KHONG duoc phep anh huong nghiep vu thu hoi chinh).
 */
function toSafeDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isExpiredByDate(expiryDateStr) {
  if (!expiryDateStr) return false;
  const expiry = new Date(expiryDateStr);
  if (Number.isNaN(expiry.getTime())) return false;
  const expiryDayMs = Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth(), expiry.getUTCDate());

  const nowVn = new Date(Date.now() + VN_OFFSET_MS);
  const todayDayMs = Date.UTC(nowVn.getUTCFullYear(), nowVn.getUTCMonth(), nowVn.getUTCDate());

  return todayDayMs > expiryDayMs;
}

/** Ma THAT SU duoc ghi vao VOUCHER_SYNC.Voucher_Code: uu tien serial Core tra ve (ma quet cua 1 so
 * he thong co them tien to "C", vd "CE34000097607" -> "E34000097607"). */
function resolveSyncCode(voucherCode, coreResult) {
  return String((coreResult && coreResult.voucherSerial) || voucherCode || '').trim();
}

/**
 * Core bao "con dung duoc" nhung tra THIEU thong tin can de ghi so dung (v4.26) -> khong cho thu hoi.
 * Truoc day van thu hoi: thieu menh gia thi ghi 0d, thieu serial thi ma bi cat con 12 ky tu (sai ma,
 * va 2 voucher khac nhau o ky tu cuoi bi coi la trung). Tra ve mo ta loi, hoac null neu du.
 * valueAmt === undefined nghia la ket noi KHONG khai bao o "menh gia" (chu dong bo trong) - khong chan.
 */
function describeIncompleteCoreData(voucherCode, coreResult) {
  if (coreResult.valueAmt !== undefined && !(Number(coreResult.valueAmt) > 0)) {
    return `menh gia khong hop le (${coreResult.valueAmt})`;
  }
  const code = resolveSyncCode(voucherCode, coreResult);
  if (code.length > VOUCHER_SYNC_REAL_WIDTH.voucherCode) {
    return `ma voucher ghi so "${code}" dai hon ${VOUCHER_SYNC_REAL_WIDTH.voucherCode} ky tu (Core ${coreResult.voucherSerial ? 'tra serial qua dai' : 'khong tra serial'})`;
  }
  return null;
}
const INCOMPLETE_DATA_STATUS = 'INCOMPLETE_DATA';
const INCOMPLETE_DATA_MESSAGE = 'Hệ thống phát hành trả thiếu thông tin của voucher này (mệnh giá hoặc số serial) nên chưa thể thu hồi. Voucher chưa bị trừ - vui lòng báo quản trị viên.';

/**
 * Buoc 1: Quet ma -> doi chieu voi Core API xem voucher da tieu hay chua.
 * KHONG lam thay doi trang thai voucher, chi doc + ghi log.
 *
 * Giao dien chi cho phep quet (khong cho go tay), nhung vi ai co token deu goi thang
 * duoc API nay nen van can chan brute-force/do ma o phia server: khoa tam thoi neu
 * 1 nguoi dung co qua nhieu lan kiem tra ma KHONG TON TAI lien tiep (guessGuard).
 *
 * Tra cuu CSDL noi bo (VOUCHER_SYNC) TRUOC khi hoi Core: neu CHINH app nay da tung ghi nhan
 * da tieu ma nay (ke ca dang cho dong bo, Sync='N') thi CHAC CHAN da tieu - tra loi ngay,
 * khong can goi Core (nhanh hon, giam tai Core). Day CHI la duong tat de TU CHOI nhanh hon -
 * neu KHONG thay o local van PHAI hoi Core nhu cu, vi khong the ket luan "con dung duoc" chi
 * vi local chua co (co the da bi tieu qua kenh khac ngoai app nay).
 */
async function checkVoucher({ voucherCode, user, scanMethod, connectionId: requestedConnectionId }) {
  await assertUserHasCompany(user, { checkOnly: true });
  guessGuard.assertNotLocked(user.userId);
  return withUserScanLock(user.userId, async () => {
    const connectionId = await withDiagnostic('xac dinh he thong voucher duoc phep dung', () =>
      resolveAllowedConnectionId(user.userId, requestedConnectionId)
    );

    const excluded = await withDiagnostic('kiem tra cau hinh loc tien to ma', () => checkPrefixFilter(connectionId, voucherCode));
    if (excluded) {
      guessGuard.recordResult(user.userId, false);
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: 'EXCLUDED',
        message: describePrefixFilterBlock(excluded),
        connectionName: excluded.connectionName,
      });
      return {
        canRedeem: false,
        status: 'EXCLUDED',
        message: 'Ma voucher nay khong hop le cho he thong dang chon.',
      };
    }

    const own = await findOwnRecentRedemption(voucherCode, user);
    if (own) {
      guessGuard.recordResult(user.userId, true);
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: VOUCHER_STATUS.USED,
        message: `Chinh tai khoan nay vua thu hoi (TRANS_NUM ${own.transNum}), khong can goi Core`,
      });
      return { canRedeem: false, status: VOUCHER_STATUS.USED, message: own.message };
    }

    const localRedeemed = await withDiagnostic('tra cuu da thu hoi cuc bo (VOUCHER_SYNC)', () => findLocalRedemption(voucherCode));
    if (localRedeemed) {
      guessGuard.recordResult(user.userId, true);
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: VOUCHER_STATUS.USED,
        message: `Da tieu truoc do tai CSDL noi bo (TRANS_NUM ${localRedeemed.TRANS_NUM}), khong can goi Core`,
      });
      return {
        canRedeem: false,
        status: VOUCHER_STATUS.USED,
        message: 'Voucher nay da duoc su dung. Vui long quet ma voucher khac.',
      };
    }

    const result = await coreVoucherService.checkVoucher(voucherCode, { connectionId });
    guessGuard.recordResult(user.userId, result.status === VOUCHER_STATUS.UNUSED || result.status === VOUCHER_STATUS.USED);

    const attempt = await findChargedAttempt({ voucherCode, coreResult: result, connectionId, user });

    await logScan({
      user,
      voucherCode,
      scanMethod,
      action: 'CHECK',
      resultStatus: result.status,
      valueAmt: result.valueAmt,
      expiryDate: result.expiryDate,
      issueDate: result.issueDate,
      httpStatus: result.httpStatus,
      message: result.message,
      connectionName: result.connectionName,
    });

    if (attempt && attempt.isRecent) {
      // Thu ngan quet lai thay vi bam "Thu lai": van cho vao danh sach de hoan tat lan truoc.
      return {
        canRedeem: true,
        status: VOUCHER_STATUS.UNUSED,
        voucherSerial: attempt.syncCode,
        valueAmt: attempt.valueAmt,
        expiryDate: attempt.expiryDate,
        message: 'Core đã trừ voucher này ở lần thu hồi bị mất kết nối trước đó. Hãy bấm thu hồi để ghi nhận.',
      };
    }

    if (result.status === VOUCHER_STATUS.USED) {
      return {
        canRedeem: false,
        status: result.status,
        message: attempt ? CHARGED_NOT_RECORDED_MESSAGE : 'Voucher nay da duoc su dung. Vui long quet ma voucher khac.',
      };
    }

    if (result.status !== VOUCHER_STATUS.UNUSED) {
      return {
        canRedeem: false,
        status: result.status,
        message: result.message || 'Voucher khong hop le hoac khong ton tai.',
      };
    }

    // Core bao UNUSED nhung kiem tra DOC LAP tai app phat hien da qua han (xem isExpiredByDate) -
    // Core (D.Smart) khong tu chan truong hop nay, app phai tu chan them.
    if (isExpiredByDate(result.expiryDate)) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: VOUCHER_STATUS.EXPIRED,
        valueAmt: result.valueAmt,
        expiryDate: result.expiryDate,
        issueDate: result.issueDate,
        message: `Core bao UNUSED nhung da qua han su dung (expiryDate=${result.expiryDate}) - app tu chan theo kiem tra doc lap, khong goi tiep thu hoi`,
        connectionName: result.connectionName,
      });
      return {
        canRedeem: false,
        status: VOUCHER_STATUS.EXPIRED,
        message: 'Voucher nay da het han su dung. Vui long quet ma voucher khac.',
      };
    }

    const incomplete = describeIncompleteCoreData(voucherCode, result);
    if (incomplete) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: INCOMPLETE_DATA_STATUS,
        valueAmt: result.valueAmt,
        expiryDate: result.expiryDate,
        message: `Khong cho thu hoi: Core tra thieu du lieu - ${incomplete}`,
        connectionName: result.connectionName,
      });
      return { canRedeem: false, status: INCOMPLETE_DATA_STATUS, message: INCOMPLETE_DATA_MESSAGE };
    }

    // Voucher da thu hoi qua app nhung con CHO DONG BO thi Core van bao UNUSED - phai tra lai theo ma
    // duoc ghi so (khac ma quet neu co tien to "C", nen buoc tra cuu dau ham khong thay).
    const syncCode = resolveSyncCode(voucherCode, result);
    if (syncCode !== voucherCode && (await findLocalRedemption(syncCode))) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'CHECK',
        resultStatus: VOUCHER_STATUS.USED,
        message: 'Da thu hoi truoc do qua app (co ban ghi VOUCHER_SYNC), Core chua cap nhat',
        connectionName: result.connectionName,
      });
      return {
        canRedeem: false,
        status: VOUCHER_STATUS.USED,
        message: 'Voucher nay da duoc su dung. Vui long quet ma voucher khac.',
      };
    }

    return {
      canRedeem: true,
      status: result.status,
      voucherSerial: result.voucherSerial,
      valueAmt: result.valueAmt,
      issueDate: result.issueDate,
      expiryDate: result.expiryDate,
    };
  });
}

/**
 * Buoc 2: Nguoi dung xac nhan thu hoi -> goi Core API danh dau da tieu,
 * roi luu ban ghi vao VOUCHER_SYNC de doi soat hang ngay.
 *
 * Phan biet 2 loai that bai khi goi Core API danh dau tieu:
 * - Core PHAN HOI ro rang la khong cho tieu (vd voucher vua bi nguoi khac tieu truoc,
 *   het han...) -> TU CHOI thu hoi, khong luu gi ca. Day la loi nghiep vu that.
 * - Core KHONG xac nhan (mat mang, Core dang bao tri, timeout...) -> KHONG ghi nhan gi, bao loi de
 *   thu ngan bam lai cho den khi duoc (v4.29, theo yeu cau nguoi dung - truoc day van cho thu hoi
 *   voi Sync='N' roi gui lai sau). Xem redeemOnCore() ve truong hop Core DA tru nhung mat phan hoi.
 *
 * QUAN TRONG (chong 2 nguoi quet trung ma gan nhu cung luc): lay khoa sp_getapplock TRUOC
 * khi goi Core, giu khoa xuyen suot ca lenh goi Core LAN ghi VOUCHER_SYNC, chi nha khoa khi
 * commit/rollback. Truoc day khoa chi bao quanh buoc ghi DB (sau khi da goi Core xong) nen 2
 * request trung ma van goi Core DONG THOI duoc - request "thua" trong buoc ghi DB co giao
 * dich Core THAT SU da thanh cong nhung bi mat dau vet hoan toan. Gio khoa bao truoc ca buoc
 * goi Core nen 2 request trung ma se tu dong xep hang, request thu 2 se thay ngay o buoc
 * kiem tra "da co ban ghi" ma KHONG can goi Core nua.
 */
async function redeemVoucher({ voucherCode, user, scanMethod, clientIp, connectionId: requestedConnectionId }) {
  await assertUserHasCompany(user);
  guessGuard.assertNotLocked(user.userId);
  redeemRateLimit.assertNotLocked(user.userId);
  return withUserScanLock(user.userId, () =>
    redeemOneVoucher({ voucherCode, user, scanMethod, clientIp, connectionId: requestedConnectionId })
  );
}

/** Core DA tru voucher nhung ghi VOUCHER_SYNC that bai: ghi canh bao + bao quan tri, tra ve loi de noi goi
 * nem ra. Dung chung cho thu hoi that va "Test thu hoi". */
async function reportUnrecorded({ err, voucherCode, transNum, user, scanMethod, clientIp, precheck }) {
  // Ca 2 lenh ghi canh bao ben duoi deu dung CUNG 1 pool SQL vua that bai o buoc INSERT phia
  // tren - neu nguyen nhan la mat ket noi DB (khong phai loi rieng cua 1 cau lenh), CA 2 lan
  // ghi log nay co the that bai THEO CUNG 1 ly do, khien canh bao CRITICAL bi mat hoan toan
  // (chinh tinh huong "khong duoc am tham nuot loi" ma tinh nang nay sinh ra de tranh - da bi
  // 1 dot ra soat sau phat hien). Bao boc rieng, co console.error lam kenh du phong cuoi
  // cung (luon co trong log tien trinh du DB co con song hay khong).
  //
  // v4.26: 2 noi ghi doc lap nhau (truoc day noi dau loi la noi sau khong duoc ghi), va gui
  // email cho quan tri ngay - khong cho ket qua, khong duoc lam cham/hong phan hoi cho quay.
  criticalAlertService.notifyUnrecorded({ voucherCode, transNum, username: user && user.username, message: err.message });
  const alertWrites = await Promise.allSettled([
    systemLogService.logExecution({
      proName: SYNC_PROC_NAME,
      pKey: transNum,
      uniqueIdGroup: voucherCode,
      status: 'CRITICAL',
      message: `Core da xac nhan thu hoi thanh cong (transRef=${err.coreTransRef || 'khong co'}) nhung ghi VOUCHER_SYNC that bai: ${err.message}. CAN DOI SOAT THU CONG NGAY - khong duoc quet lai ma nay qua app.`,
      syncRecord: 0,
    }),
    logScan({
      user,
      voucherCode,
      scanMethod,
      action: 'REDEEM',
      resultStatus: 'ERROR_UNRECORDED',
      valueAmt: precheck.valueAmt,
      clientIp,
      message: `Core da xac nhan thu hoi (transNum=${transNum}, transRef=${err.coreTransRef || 'khong co'}) nhung ghi VOUCHER_SYNC loi: ${err.message}`,
      connectionName: precheck.connectionName,
    }),
  ]);
  const failedWrites = alertWrites.filter((w) => w.status === 'rejected');
  if (failedWrites.length) {
    // eslint-disable-next-line no-console
    console.error(
      `[CRITICAL][KHONG GHI DUOC CANH BAO VAO DB] Core da xac nhan thu hoi THANH CONG cho voucher=${voucherCode}, transNum=${transNum}, transRef=${err.coreTransRef || 'khong co'}, user=${user && user.username}. Loi ghi VOUCHER_SYNC goc: ${err.message}. Loi ghi canh bao (${failedWrites.length}/2): ${failedWrites.map((w) => w.reason.message).join(' | ')}. CAN DOI SOAT THU CONG NGAY.`
    );
  }
  const critErr = new Error('Core da xac nhan thu hoi thanh cong nhung he thong ghi nhan cuc bo bi loi.');
  critErr.statusCode = 500;
  critErr.publicMessage = 'Core da xac nhan thu hoi THANH CONG nhung he thong ghi nhan cuc bo bi loi. KHONG quet lai ma nay - vui long bao quan tri vien NGAY de doi soat thu cong.';
  return critErr;
}

// Core CO tra loi nhung vi ly do tam thoi/cau hinh (sai API key, bi gioi han toc do...), chua tru voucher.
const TEMPORARY_HTTP_STATUSES = [401, 403, 408, 429];
// Loi xay ra TRUOC khi lenh toi duoc Core -> chac chan Core chua tru.
const NOT_SENT_CODES = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'];

const CORE_UNAVAILABLE_STATUS = 'CORE_UNAVAILABLE';
const CORE_UNAVAILABLE_MESSAGE = 'Mất kết nối với hệ thống voucher. Voucher CHƯA được ghi nhận - hãy bấm "Thử lại".';
const CHARGED_NOT_RECORDED_MESSAGE = 'Core đã trừ voucher này ở lần thu hồi bị mất kết nối trước đó nhưng hệ thống chưa ghi nhận. Vui lòng báo quản trị viên để đối soát.';

function neverReachedCore(err) {
  for (let e = err; e; e = e.cause) {
    if (e.blockedBySsrfGuard || NOT_SENT_CODES.includes(e.code)) return true;
  }
  return false;
}

/** Core bao "da dung" - co phai do CHINH lan gui bi mat ket noi truoc do o diem nay khong? Core ghi ro
 * da tieu tai cua hang (usedAtStoreDate) thi chac chan khong phai. */
async function findChargedAttempt({ voucherCode, coreResult, connectionId, user }) {
  if (coreResult.status !== VOUCHER_STATUS.USED || coreResult.usedAtStoreDate) return null;
  return redeemAttemptService.findOpenAttempt({ voucherCode, syncCode: resolveSyncCode(voucherCode, coreResult), connectionId, user });
}

/**
 * Gui lenh tru cho Core, chi tra ve success khi Core XAC NHAN da tru. Mat ket noi giua chung thi Core co
 * the da tru roi ma app khong nhan duoc tra loi, nen:
 *  1. Hoi lai Core ngay: vua CHUA dung ma gio DA dung -> chinh lenh nay da tru, coi nhu thanh cong.
 *  2. Khong hoi duoc/van chua dung -> luu lai lan gui nay (redeemAttemptService) de lan bam "Thu lai" sau
 *     nhan ra, va tra ve coreUnavailable - noi goi KHONG duoc ghi nhan thu hoi.
 */
async function redeemOnCore({ voucherCode, syncCode, user, transNum, precheck, connectionId }) {
  let result = null;
  let callError = null;
  try {
    result = await coreVoucherService.redeemVoucher(voucherCode, {
      username: user.username,
      locationsGroup: user.locationsGroup,
      locationsDetail: user.locationsDetail,
      transNum,
      connectionId,
    });
  } catch (err) {
    callError = err;
  }

  const confirmed = (note) => ({
    success: true,
    status: 'REDEEMED',
    transRef: null,
    redeemedAt: new Date().toISOString(),
    connectionName: precheck.connectionName,
    message: note,
  });

  if (result) {
    if (result.success) return result;
    if (TEMPORARY_HTTP_STATUSES.includes(result.httpStatus)) {
      return { success: false, coreUnavailable: true, message: result.message };
    }
    // Lan gui truoc den Core cham, xong dung luc lan nay dang gui.
    const attempt = await findChargedAttempt({ voucherCode, coreResult: result, connectionId, user });
    return attempt && attempt.isRecent ? confirmed('Core da tru o lan gui truoc bi mat ket noi') : result;
  }

  const unavailable = { success: false, coreUnavailable: true, coreDown: callError.coreUnreachable !== false, message: callError.message };
  if (neverReachedCore(callError)) return unavailable;

  try {
    const after = await coreVoucherService.checkVoucher(voucherCode, { connectionId });
    unavailable.coreDown = false;
    if (after.status === VOUCHER_STATUS.USED) {
      return after.usedAtStoreDate
        ? { success: false, status: VOUCHER_STATUS.USED, message: 'Voucher vừa được sử dụng tại cửa hàng khác. Vui lòng quét mã khác.' }
        : confirmed('Mat phan hoi luc gui lenh, hoi lai thi Core xac nhan da tru');
    }
  } catch (err) {
    // Van mat ket noi - luu lai lan gui o duoi.
  }
  try {
    await redeemAttemptService.saveAttempt({ transNum, voucherCode, syncCode, connectionId, user, precheck, errorMessage: callError.message });
  } catch (err) {
    logger.error({ err, voucherCode, transNum }, 'Khong luu duoc lan thu hoi chua ro ket qua');
  }
  return unavailable;
}

/**
 * Phan "loi" thuc su cua redeemVoucher() - xu ly DUNG 1 ma voucher, KHONG tu khoa
 * (withUserScanLock)/KHONG tu kiem tra guessGuard/redeemRateLimit o day. Tach rieng de
 * redeemVoucherBatch() (quet nhieu - thu hoi 1 lan, xem ben duoi) goi lai duoc NHIEU LAN
 * ben trong CUNG 1 lan giu khoa user-scan (khong the goi lai redeemVoucher() cho tung ma
 * trong 1 vong lap - withUserScanLock dung 1 transaction/ket noi RIENG moi lan goi (xem ghi
 * chu cua no), nen goi long nhau se bi chinh no tu choi vi nhin tu goc SQL Server la 2 "session"
 * khac nhau dang tranh chap cung 1 khoa, du cung 1 tai khoan/1 request logic).
 */
async function redeemOneVoucher({ voucherCode, user, scanMethod, clientIp, connectionId: requestedConnectionId, invoiceNumber, isResubmit = false }) {
  {
    const connectionId = await withDiagnostic('xac dinh he thong voucher duoc phep dung', () =>
      resolveAllowedConnectionId(user.userId, requestedConnectionId)
    );

    const excluded = await withDiagnostic('kiem tra cau hinh loc tien to ma', () => checkPrefixFilter(connectionId, voucherCode));
    if (excluded) {
      guessGuard.recordResult(user.userId, false);
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: 'EXCLUDED',
        clientIp,
        message: `Tu choi thu hoi: ${describePrefixFilterBlock(excluded)}`,
        connectionName: excluded.connectionName,
      });
      return {
        success: false,
        status: 'EXCLUDED',
        message: 'Ma voucher nay khong hop le cho he thong dang chon.',
      };
    }

    // Tra truoc khi hoi Core, de tra loi dung ca khi Core dang mat ket noi. Chi coi la THANH CONG khi man
    // hinh bao day la lan gui lai (lan truoc khong nhan duoc tra loi); con lai chi noi ro ly do. Ca 2
    // truong hop deu KHONG ghi them gi.
    const own = await findOwnRecentRedemption(voucherCode, user);
    if (own) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: VOUCHER_STATUS.USED,
        clientIp,
        message: `Khong ghi them: chinh tai khoan nay vua thu hoi (transNum=${own.transNum})${isResubmit ? ', gui lai do mat mang tai quay' : ''}`,
        connectionName: own.connectionName,
      });
      return isResubmit
        ? { success: true, status: 'REDEEMED', alreadyRecorded: true, ...own }
        : { success: false, status: VOUCHER_STATUS.USED, message: own.message };
    }

    // Kiem tra lai ngay truoc khi tieu de tranh doi tac bam xac nhan sau khi da co nguoi khac tieu truoc.
    // Buoc nay BAT BUOC phai goi duoc Core (khong co no thi khong biet voucher con hop le hay khong),
    // nen loi ket noi o day van chan giao dich nhu cu, KHONG dua vao hang doi.
    let precheck;
    try {
      precheck = await coreVoucherService.checkVoucher(voucherCode, { connectionId });
    } catch (err) {
      if (err.coreUnreachable === undefined) throw err; // khong phai loi goi Core (vd he thong voucher bi khoa)
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: CORE_UNAVAILABLE_STATUS,
        clientIp,
        message: `Khong thu hoi: khong hoi duoc trang thai voucher tren Core (${err.message})`,
      });
      return { success: false, status: CORE_UNAVAILABLE_STATUS, retryable: true, coreDown: err.coreUnreachable, message: CORE_UNAVAILABLE_MESSAGE };
    }
    guessGuard.recordResult(user.userId, precheck.status === VOUCHER_STATUS.UNUSED || precheck.status === VOUCHER_STATUS.USED);

    // Thu lai sau lan mat ket noi: Core da tru tu lan truoc, chi con phai ghi nhan.
    const attempt = await findChargedAttempt({ voucherCode, coreResult: precheck, connectionId, user });
    const resumed = attempt && attempt.isRecent ? attempt : null;
    if (resumed) {
      precheck = { ...precheck, voucherSerial: resumed.syncCode, valueAmt: resumed.valueAmt, expiryDate: resumed.expiryDate };
    }

    if (precheck.status !== VOUCHER_STATUS.UNUSED && !resumed) {
      const retryable = TEMPORARY_HTTP_STATUSES.includes(precheck.httpStatus);
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: precheck.status,
        clientIp,
        message: 'Tu choi thu hoi: voucher khong con o trang thai UNUSED khi xac nhan',
        connectionName: precheck.connectionName,
      });
      return {
        success: false,
        status: precheck.status,
        retryable,
        // C3: uu tien ly do THAT tu Core (vd thong bao 429 "dang gioi han, cho X giay") thay vi
        // luon ghi co dinh "da doi trang thai" - sai lech neu ly do that khac (gioi han goi, Core
        // tra ve loi khac...), dung lai thong bao cu chi khi Core khong cho biet ly do gi ca.
        message: attempt ? CHARGED_NOT_RECORDED_MESSAGE : precheck.message || 'Voucher da doi trang thai, vui long quet lai truoc khi thu hoi.',
      };
    }

    // Core bao UNUSED nhung kiem tra DOC LAP tai app phat hien da qua han - xem ghi chu chi tiet
    // o checkVoucher()/isExpiredByDate(). Chan o day la lop phong ho THEM (ngoai buoc da chan o
    // checkVoucher()), phong truong hop goi thang API thu hoi ma bo qua buoc kiem tra tren giao dien.
    if (!resumed && isExpiredByDate(precheck.expiryDate)) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: VOUCHER_STATUS.EXPIRED,
        clientIp,
        valueAmt: precheck.valueAmt,
        expiryDate: precheck.expiryDate,
        message: `Tu choi thu hoi: Core bao UNUSED nhung da qua han su dung (expiryDate=${precheck.expiryDate}) - app tu chan theo kiem tra doc lap`,
        connectionName: precheck.connectionName,
      });
      return {
        success: false,
        status: VOUCHER_STATUS.EXPIRED,
        message: 'Voucher nay da het han su dung. Vui long quet ma voucher khac.',
      };
    }

    const incomplete = resumed ? null : describeIncompleteCoreData(voucherCode, precheck);
    if (incomplete) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: INCOMPLETE_DATA_STATUS,
        clientIp,
        expiryDate: precheck.expiryDate,
        message: `Tu choi thu hoi: Core tra thieu du lieu - ${incomplete}`,
        connectionName: precheck.connectionName,
      });
      return { success: false, status: INCOMPLETE_DATA_STATUS, message: INCOMPLETE_DATA_MESSAGE };
    }

    // Dung lai ma giao dich da gui cho Core o lan truoc, de 2 ben doi chieu duoc.
    const transNum = resumed ? resumed.transNum : generateTransNum();
    const callCore = resumed
      ? async () => ({
          success: true,
          status: 'REDEEMED',
          transRef: null,
          redeemedAt: new Date().toISOString(),
          connectionName: precheck.connectionName,
          message: 'Core da tru o lan gui truoc bi mat ket noi, ghi nhan khi thu lai',
        })
      : (syncCode) => redeemOnCore({ voucherCode, syncCode, user, transNum, precheck, connectionId });

    let outcome;
    try {
      outcome = await redeemAndInsertGuarded({ user, transNum, voucherCode, precheck, connectionId, invoiceNumber, callCore });
    } catch (err) {
      // C1: neu Core DA XAC NHAN thu hoi thanh cong nhung buoc ghi VOUCHER_SYNC
      // van that bai vi ly do khac (het gio cho khoa, tran so valueAmt, mat ket noi DB giua
      // chung...), day la 1 giao dich CO THAT nhung co nguy co mat dau vet hoan toan - PHAI ghi
      // canh bao muc CRITICAL de quan tri doi soat thu cong, KHONG duoc de loi troi qua am tham.
      if (err.coreConfirmedSuccess) {
        throw await reportUnrecorded({ err, voucherCode, transNum, user, scanMethod, clientIp, precheck });
      }
      throw err;
    }

    if (outcome.duplicate) {
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: VOUCHER_STATUS.USED,
        clientIp,
        message: 'Tu choi thu hoi: da co ban ghi VOUCHER_SYNC khac ghi nhan dung luc (chan trung theo ma voucher)',
        connectionName: precheck.connectionName,
      });
      return {
        success: false,
        status: VOUCHER_STATUS.USED,
        message: 'Voucher nay vua duoc thu hoi (co the tu thiet bi/quay khac). Vui long quet ma khac.',
      };
    }

    const { redeemResult } = outcome;
    if (!redeemResult.success) {
      const { coreUnavailable } = redeemResult;
      await logScan({
        user,
        voucherCode,
        scanMethod,
        action: 'REDEEM',
        resultStatus: coreUnavailable ? CORE_UNAVAILABLE_STATUS : redeemResult.status || 'ERROR',
        clientIp,
        message: coreUnavailable ? `Chua ghi nhan, cho thu lai: Core khong xac nhan lenh tru (${redeemResult.message}), transNum=${transNum}` : redeemResult.message,
        connectionName: precheck.connectionName,
      });
      if (coreUnavailable) {
        return { success: false, status: CORE_UNAVAILABLE_STATUS, retryable: true, coreDown: !!redeemResult.coreDown, message: CORE_UNAVAILABLE_MESSAGE };
      }
      return {
        success: false,
        status: redeemResult.status,
        message: redeemResult.message || 'Thu hoi voucher that bai, vui long quet ma khac.',
      };
    }

    // M19: CHI dem lan THU HOI THAT SU THANH CONG (toi day la chac chan thanh cong - duplicate/
    // that bai da return som o tren) vao bo dem gioi han toc do (redeemRateLimit.js) - khong tinh
    // cac lan bi tu choi/loi, tranh phat nham 1 tai khoan dang bi loi he thong lien tuc (khong
    // phai hanh vi gian lan).
    redeemRateLimit.recordSuccess(user.userId);

    await systemLogService.logExecution({
      proName: SYNC_PROC_NAME,
      pKey: transNum,
      uniqueIdGroup: voucherCode,
      status: 'SUCCESS',
      message: 'Da bao Core API thu hoi thanh cong (dong bo ngay)',
      syncRecord: 1,
    });

    await logScan({
      user,
      voucherCode,
      scanMethod,
      action: 'REDEEM',
      resultStatus: 'REDEEMED',
      valueAmt: precheck.valueAmt,
      clientIp,
      message: redeemResult.message,
      connectionName: precheck.connectionName,
    });

    return {
      success: true,
      status: 'REDEEMED',
      transNum,
      valueAmt: precheck.valueAmt,
      redeemedAt: redeemResult.redeemedAt,
      connectionName: precheck.connectionName,
    };
  }
}

// Gioi han so ma toi da trong 1 lan "Thu hoi tat ca" (che do Quet nhieu) - chan bo gio han thoi
// gian giu khoa user-scan (ca lo xu ly tuan tu BEN TRONG 1 lan giu khoa, xem redeemVoucherBatch)
// va khop voi nguong gioi han toc do mac dinh (REDEEM_RATE_LIMIT_MAX=20/phut, xem redeemRateLimit.js) -
// 1 lo qua lon se tu dong bi cham giua chung boi chinh co che chong gian lan nay.
const MAX_BATCH_SIZE = 20;

/**
 * "Quet nhieu - Thu hoi 1 lan": nhan 1 danh sach ma voucher (da quet/kiem tra truoc do o man
 * hinh, con UNUSED tai thoi diem quet), xu ly THU HOI THAT tuan tu TUNG MA MOT trong CUNG 1 lan
 * giu khoa user-scan (xem redeemOneVoucher() o tren) - Core Voucher API khong co san 1 API thu
 * hoi hang loat nen ban chat van la N lan goi rieng le, chi gop lai o 1 request/1 khoa duy nhat.
 *
 * KHONG the "tat ca hoac khong gi ca" (atomic): mot khi 1 ma da goi Core thanh cong THAT SU,
 * khong the hoan tac (Core khong co API "huy thu hoi") - nen xu ly theo kieu "tiep tuc du co
 * loi": 1 ma loi (da bi tieu truoc, mat mang...) CHI lam ma do that bai, KHONG dung ca lo, cac ma
 * con lai van duoc xu ly binh thuong. Tra ve ket qua RIENG cho TUNG ma (voucherCode, success,
 * status, message...) de giao dien tu tinh lai tong THUC THU (chi tinh ma success). `retryable` = chua ghi
 * nhan vi Core khong xac nhan, thu ngan bam "Thu lai" duoc. Rieng khi mat han ket noi Core thi dung goi
 * tiep cac ma con lai (moi ma se cho het timeout), tra ve retryable ngay (v4.29).
 *
 * Kiem tra lai guessGuard/redeemRateLimit TRUOC MOI ma (khong chi 1 lan dau) - neu 1 trong 2 co
 * che nay kich hoat GIUA chung lo (vd lo 20 ma dung dung nguong toc do, hoac qua nhieu ma khong
 * hop le lien tiep trong lo), CAC MA CON LAI dung xu ly ngay (khong goi Core nua), danh dau ro
 * "SKIPPED" kem ly do - tranh tiep tuc goi Core khi da biet chac se bi tu choi.
 */
// So hoa don (v3.80): TUY CHON, thuoc he thong ban hang RIENG cua doi tac (app nay khong tich
// hop gi voi he thong do, chi luu lai THEO YEU CAU nguoi dung de doi chieu sau nay) - dung
// CHUNG 1 gia tri cho CA LO (1 khach thanh toan gop nhieu voucher = 1 hoa don). Gioi han do dai
// khop dung cot VoucherRedemptionInvoices.InvoiceNumber (nvarchar(50), sql/039).
const MAX_INVOICE_NUMBER_LEN = 50;
function sanitizeInvoiceNumber(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  return trimmed ? trimmed.slice(0, MAX_INVOICE_NUMBER_LEN) : null;
}

async function redeemVoucherBatch({ voucherCodes, resubmittedCodes = [], user, scanMethod, clientIp, connectionId, invoiceNumber: rawInvoiceNumber }) {
  await assertUserHasCompany(user);
  if (!Array.isArray(voucherCodes) || !voucherCodes.length) {
    const err = new Error('Danh sach ma voucher rong');
    err.statusCode = 400;
    err.publicMessage = 'Chua co voucher nao trong danh sach de thu hoi.';
    throw err;
  }
  const invoiceNumber = sanitizeInvoiceNumber(rawInvoiceNumber);

  // Loai trung (giu dung ma QUET DAU TIEN, bo cac lan quet trung lap sau do trong cung 1 lo) +
  // chan toi da MAX_BATCH_SIZE ma - KHONG bao loi khi vuot qua, chi lay dung MAX_BATCH_SIZE ma
  // DAU TIEN va bo qua phan con lai (giao dien da chan tu truoc o client, day la lop phong ho
  // them o server, khong can lam gian doan nguoi dung voi 1 loi kho hieu).
  const seen = new Set();
  const codes = [];
  for (const raw of voucherCodes) {
    const code = String(raw || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
    if (codes.length >= MAX_BATCH_SIZE) break;
  }
  if (!codes.length) {
    const err = new Error('Danh sach ma voucher rong sau khi loc');
    err.statusCode = 400;
    err.publicMessage = 'Chua co voucher hop le nao trong danh sach de thu hoi.';
    throw err;
  }

  guessGuard.assertNotLocked(user.userId);
  redeemRateLimit.assertNotLocked(user.userId);

  // Cac ma man hinh da gui o lan truoc nhung khong nhan duoc tra loi (mat mang tai quay).
  const resubmitted = new Set(resubmittedCodes.map((c) => String(c || '').trim()));

  return withUserScanLock(user.userId, async () => {
    const results = [];
    let skipRemaining = null;
    let isCoreDown = false;

    for (const voucherCode of codes) {
      if (isCoreDown) {
        results.push({ voucherCode, success: false, status: CORE_UNAVAILABLE_STATUS, retryable: true, message: CORE_UNAVAILABLE_MESSAGE });
        continue;
      }
      if (skipRemaining) {
        results.push({ voucherCode, success: false, status: 'SKIPPED', message: skipRemaining });
        continue;
      }

      try {
        guessGuard.assertNotLocked(user.userId);
        redeemRateLimit.assertNotLocked(user.userId);
      } catch (guardErr) {
        skipRemaining = guardErr.publicMessage || guardErr.message;
        results.push({ voucherCode, success: false, status: 'SKIPPED', message: skipRemaining });
        continue;
      }

      try {
        const { coreDown, ...outcome } = await redeemOneVoucher({ voucherCode, user, scanMethod, clientIp, connectionId, invoiceNumber, isResubmit: resubmitted.has(voucherCode) });
        isCoreDown = !!coreDown;
        results.push({ voucherCode, ...outcome });
      } catch (err) {
        // Boc loi tung ma rieng le (ke ca loi CRITICAL "Core da xac nhan nhung ghi DB that bai" -
        // da duoc ghi canh bao/log day du BEN TRONG redeemOneVoucher/redeemAndInsertGuarded truoc
        // khi throw) - KHONG de 1 ma loi lam sap ca response, cac ma con lai van duoc xu ly tiep.
        results.push({ voucherCode, success: false, status: 'ERROR', retryable: !!err.retryable, message: err.publicMessage || err.message });
      }
    }

    return results;
  });
}

/** Tim ban ghi da thu hoi (neu co) cua 1 ma voucher trong VOUCHER_SYNC - dung index co san
 * IX_VOUCHER_SYNC_Voucher_Code (sql/003) nen tra cuu nhanh du bang co nhieu du lieu. */
async function findLocalRedemption(voucherCode) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('voucherCode', sql.NVarChar(24), voucherCode)
    .query(`
      SELECT TOP 1 TRANS_NUM
      FROM dbo.VOUCHER_SYNC
      WHERE Voucher_Code = @voucherCode
      ORDER BY Created_Date DESC
    `);
  return result.recordset[0] || null;
}

// Khop voi thoi gian mot thu ngan con dung o man hinh do de bam lai sau khi mat mang.
const OWN_REDEMPTION_MINUTES = 30;

/** Giao dich CHINH tai khoan nay vua ghi nhan cho ma nay (v4.30). Mang o quay mat dung luc bam thu hoi thi
 * app da ghi nhan ma man hinh khong nhan duoc tra loi - can noi ro thay vi bao "da duoc su dung".
 * Chua hoi Core nen chua co serial: ma quet dang "C" + 12 ky tu thi lay 12 ky tu cuoi. */
async function findOwnRecentRedemption(voucherCode, user) {
  const pool = await getPool();
  const { recordset } = await pool
    .request()
    .input('voucherCode', sql.NVarChar(24), voucherCode)
    .input('syncCode', sql.NVarChar(24), voucherCode.slice(-VOUCHER_SYNC_REAL_WIDTH.voucherCode))
    .input('userId', sql.Int, user.userId)
    .input('minutes', sql.Int, OWN_REDEMPTION_MINUTES)
    .query(`
      SELECT TOP 1 v.TRANS_NUM, v.VALUE_AMT, CONVERT(VARCHAR(5), v.Created_Date, 108) AS RedeemedTime,
        c.ConnectionName, i.InvoiceNumber
      FROM dbo.VOUCHER_SYNC v
      LEFT JOIN dbo.VoucherRedemptionConnections c ON c.TransNum = v.TRANS_NUM
      LEFT JOIN dbo.VoucherRedemptionInvoices i ON i.TransNum = v.TRANS_NUM
      WHERE v.Voucher_Code IN (@voucherCode, @syncCode) AND v.userid = @userId
        AND v.Computer_name = 'PARTNER_REDEMPTION_APP' AND v.Status = 'REDEEMED'
        AND v.Created_Date > DATEADD(MINUTE, -@minutes, GETDATE())
      ORDER BY v.Created_Date DESC
    `);
  const row = recordset[0];
  if (!row) return null;
  return {
    transNum: String(row.TRANS_NUM).trim(),
    valueAmt: Number(row.VALUE_AMT),
    connectionName: row.ConnectionName,
    invoiceNumber: row.InvoiceNumber || null,
    message: `Voucher này bạn vừa thu hồi thành công lúc ${row.RedeemedTime}${row.InvoiceNumber ? ` (số hóa đơn ${row.InvoiceNumber})` : ''}, đã có trong báo cáo.`,
  };
}

/** Ep valueAmt ve 1 so hop le, an toan de ghi vao cot Numeric(18,2) - Core la he thong ngoai
 * khong do app nay kiem soat, phan hoi co the thieu/sai kieu/qua lon (VD tran so gay loi
 * INSERT, chinh la 1 nguyen nhan khien buoc ghi VOUCHER_SYNC that bai sau khi Core da xac
 * nhan thanh cong - xem C1). Gia tri khong hop le -> coi la 0 va ghi log canh bao, KHONG de
 * loi troi ra ngoai lam mat ca giao dich. */
function sanitizeValueAmt(rawValueAmt, { voucherCode, transNum } = {}) {
  const n = Number(rawValueAmt);
  const MAX_SAFE_AMT = 9999999999999999.99; // gioi han cua Numeric(18,2)
  if (!Number.isFinite(n) || n < 0 || n > MAX_SAFE_AMT) {
    // eslint-disable-next-line no-console
    console.warn(`[voucherService] valueAmt tra ve tu Core khong hop le (${rawValueAmt}) cho voucher ${voucherCode} (transNum ${transNum}) - da ghi la 0, can kiem tra lai mapping/du lieu Core.`);
    return 0;
  }
  return n;
}

// Do rong THAT cua cac cot string trong VOUCHER_SYNC (bang Core cu, KHONG duoc doi cau truc) -
// xac nhan TRUC TIEP qua INFORMATION_SCHEMA.COLUMNS tren production (dot ra soat sau loi that
// "String or binary data would be truncated" voi 1 ma Fuji 13 ky tu) - HEP HON NHIEU so voi cac
// gia tri sql.NChar/NVarChar(...) app tung khai bao o INSERT phia duoi (do chi la "y dinh" phia
// client luc dau, khong phai do rong CỘT THẬT - SQL Server van tu choi neu gia tri thuc te vuot
// qua do rong that). Nguyen nhan cu the da xac nhan: ma QUET cua doi tac (vd Fuji) co dang
// "C" + serial (vd "CE21000044090", 13 ky tu) - serial Core tra ve o truong voucherSerial
// ("E21000044090") CHI 12 ky tu, chu "C" them o dau chi la quy uoc in/quet VAT LY cua doi tac,
// khong phai 1 phan cua serial goc trong Core (doi chieu du lieu HCRC that: cot "MÃ VOUCHER"
// tren bao cao luon dang "E..." 12 ky tu, KHONG BAO GIO co "C" - vi ma quet cua HCRC von di da
// khong co tien to nay, nen chua bao gio gap loi tran cot). Them 3 cot khac cung co cung kieu
// loi tiem an (app khai bao rong hon that, chua tung kich hoat vi du lieu thuc te tinh co van
// vua, nhung van la 1 qua bom hen gio) - sua dong bo luon, khong doi den khi gap loi moi vá tiep.
const VOUCHER_SYNC_REAL_WIDTH = {
  userName: 30, // User_Name nchar(30) - app tung khai bao NChar(60)
  voucherSerial: 50, // Voucher_Serial nvarchar(50) - app tung khai bao NVarChar(100)
  voucherCode: 12, // Voucher_Code nvarchar(12) - app tung khai bao NVarChar(24)
  locationsGroup: 50, // Locations_Group nvarchar(50) - app tung khai bao NVarChar(100)
  locationsDetail: 50, // Locations_Detail nvarchar(50) - app tung khai bao NVarChar(100)
  locationDetailName: 100, // Location_DetailName nvarchar(100) - app tung khai bao NVarChar(200)
  locationGroupName: 50, // Location_GroupName - chua xac dinh ro do rong that, dung tam bang
  // voi locationsGroup (cung la 1 cot "nhom" kieu cu, kha nang cao cung quy uoc kich thuoc).
};

/** Cat gia tri ve DUNG do rong cot that truoc khi ghi VOUCHER_SYNC, canh bao ro trong log neu
 * thuc su phai cat bot (de admin biet ma theo doi/kiem tra lai nguon du lieu, khong am tham mat
 * thong tin ma khong ai hay biet). `allowNull`: giu nguyen NULL thay vi ep thanh chuoi rong (dung
 * cho locationDetailName - tai khoan chua gan diem tieu la tinh huong binh thuong, khac voi "co
 * gia tri nhung qua dai"). */
function truncateForSync(value, fieldKey, { voucherCode, transNum, allowNull = false } = {}) {
  if (allowNull && (value === null || value === undefined)) return null;
  const maxLen = VOUCHER_SYNC_REAL_WIDTH[fieldKey];
  const str = String(value || '').trim();
  if (str.length > maxLen) {
    // eslint-disable-next-line no-console
    console.warn(`[voucherService] Gia tri ghi vao VOUCHER_SYNC.${fieldKey} ("${str}") dai hon do rong cot that (${maxLen} ky tu) cho voucher ${voucherCode} (transNum ${transNum}) - da CAT CON ${maxLen} ky tu dau de tranh loi SQL, can kiem tra lai nguon du lieu (ten dai qua muc thong thuong?).`);
  }
  return str.slice(0, maxLen);
}

const TEST_LOCATION_NAME = 'Test kết nối API';
const TEST_SCAN_METHOD = 'TEST_API';

function badRequest(message) {
  const err = new Error(message);
  err.statusCode = 400;
  err.publicMessage = message;
  return err;
}

/**
 * "Test thu hoi" o man "Ket noi API" - TIEU VOUCHER THAT, nen phai ghi vao VOUCHER_SYNC nhu giao dich
 * thuong, dung ten nguoi bam (v4.28, theo yeu cau nguoi dung). Truoc day chi ghi log test: Core da tru
 * ma bao cao khong co, khong ai biet ai lam.
 *
 * `callCore(phase, vars)` goi Core theo DUNG cau hinh dang test (co the chua luu) va tu ghi log test.
 * Tra ve { result, transNum } - transNum = null neu Core khong tru voucher.
 */
async function testRedeemVoucher({ voucherCode, user, clientIp, connection, callCore }) {
  // Phai kiem tra truoc: can menh gia/serial de ghi so, va can biet chac voucher CHUA dung.
  const { normalized } = await callCore('check', { code: voucherCode });
  if (normalized.status !== VOUCHER_STATUS.UNUSED) {
    throw badRequest(`Chỉ test thu hồi được voucher CHƯA dùng - Core đang báo trạng thái "${normalized.status || 'không xác định'}". Hãy dùng "Test kiểm tra" để xem chi tiết.`);
  }
  const incomplete = describeIncompleteCoreData(voucherCode, normalized);
  if (incomplete) {
    throw badRequest(`Chưa test thu hồi được vì API kiểm tra trả thiếu dữ liệu để ghi báo cáo: ${incomplete}. Hãy xem lại phần ánh xạ ở tab "API kiểm tra".`);
  }

  const connectionName = connection.name || 'Kết nối chưa lưu';
  const precheck = { ...normalized, connectionName };
  const transNum = generateTransNum();
  let result = null;
  let callError = null;
  const testRedeem = async () => {
    try {
      result = await callCore('redeem', {
        code: voucherCode,
        username: user.username,
        locationsGroup: user.locationsGroup || '',
        locationsDetail: user.locationsDetail || '',
        transNum,
      });
    } catch (err) {
      callError = err;
    }
    let success = !!(result && result.normalized.success);
    if (!success) {
      // Dang test cau hinh nen "khong thanh cong" co the chi vi khai bao sai o success, hoac mat phan
      // hoi - hoi lai Core: vua CHUA dung ma gio DA dung thi chinh lan nay da tru.
      try {
        success = (await callCore('check', { code: voucherCode })).normalized.status === VOUCHER_STATUS.USED;
      } catch (err) {
        // Khong hoi lai duoc - bao loi goc o duoi.
      }
    }
    return { success, status: success ? 'REDEEMED' : 'ERROR', transRef: result ? result.normalized.transRef : null, connectionName };
  };

  let outcome;
  try {
    outcome = await redeemAndInsertGuarded({ user, transNum, voucherCode, precheck, connectionId: connection.id, callCore: testRedeem, isTest: true });
  } catch (err) {
    if (err.coreConfirmedSuccess) {
      throw await reportUnrecorded({ err, voucherCode, transNum, user, scanMethod: TEST_SCAN_METHOD, clientIp, precheck });
    }
    throw err;
  }
  if (outcome.duplicate) throw badRequest('Voucher này đã được thu hồi qua hệ thống trước đó - không test lại được.');

  const deducted = outcome.redeemResult.success;
  await logScan({
    user,
    voucherCode,
    scanMethod: TEST_SCAN_METHOD,
    action: 'REDEEM',
    resultStatus: deducted ? 'REDEEMED' : 'ERROR',
    valueAmt: precheck.valueAmt,
    clientIp,
    message: `Test thu hoi o man "Ket noi API"${deducted ? ` - da ghi bao cao, transNum=${transNum}` : ' - Core khong tru voucher'}`,
    connectionName,
  });
  if (!deducted && callError) throw callError;
  return { result, transNum: deducted ? transNum : null };
}

/**
 * Goi Core API thu hoi VA ghi VOUCHER_SYNC trong CUNG 1 khoa (sp_getapplock, theo dung ma
 * voucher, pham vi 1 transaction) - xem ghi chu H5 o redeemVoucher() phia tren ve ly do gop
 * lai. KHONG can doi schema VOUCHER_SYNC (bang dung chung voi he thong Core, khong duoc phep
 * sua cau truc).
 *
 * Tra ve:
 *  - { duplicate: true } neu da co ban ghi VOUCHER_SYNC khac cho ma nay (phat hien ben trong
 *    khoa, truoc khi goi Core - tranh goi Core mot cach thua thai khi da chac chan trung).
 *  - { duplicate: false, redeemResult } cho moi truong hop con lai. CHI ghi VOUCHER_SYNC khi
 *    redeemResult.success = true, tuc Core da xac nhan tru.
 *
 * `callCore(syncCode)` gui lenh tru (hoac nhan ra lan truoc da tru) va KHONG duoc nem loi ket noi.
 *
 * Neu buoc INSERT that bai SAU KHI Core da xac nhan thanh cong that su (khong phai do bat
 * loi ket noi Core), loi nem ra duoc gan them err.coreConfirmedSuccess=true de ham goi (C1)
 * biet day la 1 giao dich CO THAT can canh bao khan, khong phai loi thong thuong.
 */
async function redeemAndInsertGuarded({ user, transNum, voucherCode, precheck, connectionId, invoiceNumber, callCore, isTest = false }) {
  const pool = await getPool();
  // Test tu man "Ket noi API" (xem testRedeemVoucher): khong tinh cho diem/cong ty nao, du tai khoan
  // quan tri co dang gan diem - de khong lan vao doanh thu that cua diem do.
  const locationCode = isTest ? null : user.locationsDetail;
  // Location_DetailName: tra ten theo LocationCode (Locations_Detail co cot ma ro rang de doi chieu).
  const locationDetailName = isTest ? TEST_LOCATION_NAME : await locationService.getDetailNameByCode(locationCode);
  // sql/054 (theo yeu cau nguoi dung): Locations_Group/Location_GroupName - TRUOC DAY lay tu
  // Users.Locations_Group (luon rong, khong co o nhap o man "Tai khoan") va KHONG BAO GIO dien
  // duoc Location_GroupName. Gio tra theo CONG TY cua diem tieu dang quet (qua LocationsGroupId
  // admin tu gan o man "Don vi thu hoi") - null neu Cong ty chua duoc gan, giu nguyen hanh vi cu.
  const groupInfo = await locationService.getGroupInfoByLocationCode(locationCode);
  // sql/055: chot cong ty tai thoi diem thu hoi, de sau nay chuyen diem sang cong ty khac khong lam
  // doi doanh thu cu (xem reportSql.js).
  const company = await locationService.getCompanyByLocationCode(locationCode);

  const syncVoucherCode = truncateForSync(resolveSyncCode(voucherCode, precheck), 'voucherCode', { voucherCode, transNum });

  const transaction = new sql.Transaction(pool);
  await transaction.begin();

  let redeemResult = null;

  try {
    // Gioi han thoi gian cho khoa lon hon timeout goi Core (mac dinh 8s, xem CORE_API_TIMEOUT_MS)
    // vi gio khoa nay phai bao trum ca thoi gian cho Core phan hoi, khong chi buoc ghi DB.
    const lockResult = await transaction
      .request()
      .input('resource', sql.NVarChar(255), `voucher-redeem:${syncVoucherCode}`)
      .query(`
        DECLARE @lockResult INT;
        EXEC @lockResult = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive',
          @LockOwner = 'Transaction', @LockTimeout = 15000;
        SELECT @lockResult AS lockResult;
      `);
    if ((lockResult.recordset[0] || {}).lockResult < 0) {
      const lockErr = new Error('Khong lay duoc khoa xu ly voucher (dang co request khac xu ly cung ma nay)');
      lockErr.statusCode = 409;
      lockErr.publicMessage = 'Voucher này đang được xử lý ở một yêu cầu khác. Hãy bấm "Thử lại" sau ít giây.';
      lockErr.retryable = true;
      throw lockErr;
    }

    // Doi chieu trung ma PHAI dung CUNG 1 gia tri se duoc GHI vao Voucher_Code o duoi (xem
    // truncateForSync) - neu so sanh bang ma quet goc (voucherCode, co the dai hon 12 ky tu) se
    // KHONG BAO GIO khop voi gia tri da cat ngan dang luu, lam mat tac dung chong trung hoan
    // toan cho cac he thong co ma quet dang "C" + serial (vd Fuji). Uu tien voucherSerial Core
    // tra ve (da xac nhan la gia tri dung - xem ghi chu VOUCHER_SYNC_REAL_WIDTH o tren), chi
    // fallback ve ma quet goc neu Core khong tra ve serial. Khoa o tren cung dung CHINH ma nay, de
    // cung 1 voucher quet bang 2 dang ("CE..."/"E...") van xep hang chung 1 khoa.
    const existing = await transaction
      .request()
      .input('voucherCode', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.voucherCode), syncVoucherCode)
      .query('SELECT TOP 1 TRANS_NUM FROM dbo.VOUCHER_SYNC WHERE Voucher_Code = @voucherCode');

    if (existing.recordset[0]) {
      await transaction.rollback();
      return { duplicate: true };
    }

    // Goi Core NGAY TRONG khoa (H5) - request thu 2 cung ma se cho o buoc lay khoa phia tren,
    // khong bao gio goi Core dong thoi voi request nay.
    redeemResult = await callCore(syncVoucherCode);

    if (!redeemResult.success) {
      // Core tu choi, hoac khong xac nhan (mat ket noi) - khong ghi nhan gi ca.
      await transaction.rollback();
      return { duplicate: false, redeemResult };
    }

    const safeValueAmt = sanitizeValueAmt(precheck.valueAmt, { voucherCode, transNum });

    try {
      await transaction
        .request()
        .input('userid', sql.Int, user.userId)
        .input('userName', sql.NChar(VOUCHER_SYNC_REAL_WIDTH.userName), truncateForSync(user.fullName || user.username, 'userName', { voucherCode, transNum }))
        .input('transNum', sql.Char(18), transNum)
        .input('voucherSerial', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.voucherSerial), truncateForSync(precheck.voucherSerial, 'voucherSerial', { voucherCode, transNum }))
        .input('voucherCode', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.voucherCode), syncVoucherCode)
        .input('status', sql.NVarChar(240), 'REDEEMED')
        .input('computerName', sql.NVarChar(100), 'PARTNER_REDEMPTION_APP')
        .input('locationsGroup', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.locationsGroup), truncateForSync(groupInfo ? String(groupInfo.groupId) : '', 'locationsGroup', { voucherCode, transNum }))
        .input('locationGroupName', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.locationGroupName), groupInfo ? truncateForSync(groupInfo.groupName, 'locationGroupName', { voucherCode, transNum, allowNull: true }) : null)
        .input('locationsDetail', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.locationsDetail), truncateForSync(locationCode, 'locationsDetail', { voucherCode, transNum }))
        .input('locationDetailName', sql.NVarChar(VOUCHER_SYNC_REAL_WIDTH.locationDetailName), truncateForSync(locationDetailName, 'locationDetailName', { voucherCode, transNum, allowNull: true }))
        .input('valueAmt', sql.Numeric(18, 2), safeValueAmt)
        .input('sync', sql.NVarChar(2), 'Y')
        .query(`
          INSERT INTO dbo.VOUCHER_SYNC
            (userid, User_Name, TRANS_NUM, Voucher_Serial, Voucher_Code, Created_Date,
             Status, Computer_name, Locations_Group, Location_GroupName, Locations_Detail, Location_DetailName, VALUE_AMT,
             Last_update, Sync, Sync_update)
          VALUES
            (@userid, @userName, @transNum, @voucherSerial, @voucherCode, GETDATE(),
             @status, @computerName, @locationsGroup, @locationGroupName, @locationsDetail, @locationDetailName, @valueAmt,
             GETDATE(), @sync, @sync)
        `);

      // Ghi lai he thong voucher (connectionId/connectionName) da xu ly giao dich nay, khoa theo
      // TRANS_NUM - CUNG transaction voi INSERT VOUCHER_SYNC o tren, de 2 ban ghi luon nhat quan
      // voi nhau. Can thiet de syncRetryService.js biet goi lai DUNG he thong khi giao dich nay
      // dang "cho dong bo" (xem sql/027_create_voucher_redemption_connections.sql).
      //
      // ExpiryDate (sql/048): han su dung voucher, lay tu KET QUA KIEM TRA Core NGAY TRUOC luc
      // thu hoi (precheck - cung 1 request da dung de xac nhan UNUSED/chua het han o tren), vi
      // ban than lenh thu hoi (redeemResult/Core redeem response) KHONG tra ve truong nay (xem
      // apiConnectionService.js - redeemMapping khong co expiryDatePath). Dung cho cot "Thoi han"
      // tren 3 man hinh bao cao (xem reportService.js/summaryReportService.js/usedVoucherReportService.js).
      await transaction
        .request()
        .input('transNum', sql.Char(18), transNum)
        .input('connectionId', sql.Int, connectionId || null)
        .input('connectionName', sql.NVarChar(100), redeemResult.connectionName || null)
        .input('expiryDate', sql.DateTime, toSafeDate(precheck.expiryDate))
        .input('companyId', sql.Int, company ? company.companyId : null)
        .input('companyName', sql.NVarChar(300), company ? company.companyName : null)
        .query(`
          INSERT INTO dbo.VoucherRedemptionConnections (TransNum, ConnectionId, ConnectionName, ExpiryDate, CompanyId, CompanyName)
          VALUES (@transNum, @connectionId, @connectionName, @expiryDate, @companyId, @companyName)
        `);

      // So hoa don (v3.80, TUY CHON): CUNG transaction voi 2 INSERT o tren, de nhat quan - chi
      // ghi khi nguoi dung THAT SU co dien (xem sanitizeInvoiceNumber() - null = khong dien gi).
      // Bang rieng cua app, khong dung cham VOUCHER_SYNC (xem sql/039).
      if (invoiceNumber) {
        await transaction
          .request()
          .input('transNum', sql.Char(18), transNum)
          .input('invoiceNumber', sql.NVarChar(MAX_INVOICE_NUMBER_LEN), invoiceNumber)
          .query(`
            INSERT INTO dbo.VoucherRedemptionInvoices (TransNum, InvoiceNumber)
            VALUES (@transNum, @invoiceNumber)
          `);
      }

      await transaction
        .request()
        .input('syncCode', sql.NVarChar(24), syncVoucherCode)
        .query(`
          UPDATE dbo.VoucherRedeemAttempts SET Status = 'RECORDED', ResolvedDate = GETDATE()
          WHERE SyncCode = @syncCode AND Status IN ('PENDING', 'CHARGED')
        `);
      await transaction.commit();
    } catch (insertErr) {
      // C1: Core da xac nhan that su nhung ghi DB that bai - danh dau ro de ham goi biet day la
      // giao dich CO THAT.
      insertErr.coreConfirmedSuccess = true;
      insertErr.coreTransRef = redeemResult.transRef;
      throw insertErr;
    }

    return { duplicate: false, redeemResult };
  } catch (err) {
    try {
      await transaction.rollback();
    } catch (rollbackErr) {
      // Transaction co the da tu dong rollback (vd loi ket noi) - bo qua loi rollback kep.
    }
    throw err;
  }
}

async function logScan({
  user,
  voucherCode,
  scanMethod,
  action,
  resultStatus,
  valueAmt,
  expiryDate,
  issueDate,
  httpStatus,
  clientIp,
  message,
  connectionName,
}) {
  // Cat bot chuoi dai hon do rong cot THAT truoc khi ghi - ham nay cung duoc dung de ghi CANH
  // BAO KHAN CAP (coreConfirmedSuccess o tren), nen KHONG duoc phep tu vo tinh bi loi SQL
  // "truncate" ma mat luon ca canh bao (da xay ra that trong production).
  const cap = (value, maxLen) => (value === null || value === undefined ? null : String(value).slice(0, maxLen));

  const pool = await getPool();
  await pool
    .request()
    .input('userId', sql.Int, user ? user.userId : null)
    .input('userName', sql.NVarChar(100), user ? cap(user.username, 100) : null)
    .input('locationsGroup', sql.NVarChar(100), user ? cap(user.locationsGroup, 100) : null)
    .input('locationsDetail', sql.NVarChar(100), user ? cap(user.locationsDetail, 100) : null)
    .input('voucherCode', sql.NVarChar(24), cap(voucherCode, 24))
    .input('scanMethod', sql.NVarChar(20), cap(scanMethod || 'MANUAL', 20))
    .input('action', sql.NVarChar(10), cap(action, 10))
    .input('resultStatus', sql.NVarChar(20), cap(resultStatus, 20))
    .input('valueAmt', sql.Numeric(18, 2), valueAmt || null)
    .input('expiryDate', sql.DateTime, expiryDate ? new Date(expiryDate) : null)
    .input('issueDate', sql.DateTime, issueDate ? new Date(issueDate) : null)
    .input('httpStatus', sql.Int, httpStatus || null)
    .input('message', sql.NVarChar(1000), cap(message, 1000))
    .input('clientIp', sql.NVarChar(60), cap(clientIp, 60))
    // He thong voucher (ten ket noi ApiConnections, vd "BRGmart"/"Fuji") da xu ly lan quet nay -
    // xem sql/026_add_connection_to_scan_logs.sql. null khi app chi dung fallback .env cu (chua
    // cau hinh ket noi nao) - khong co "ten he thong" nao de ghi trong truong hop do.
    .input('connectionName', sql.NVarChar(100), cap(connectionName, 100))
    .query(`
      INSERT INTO dbo.VoucherScanLogs
        (UserId, UserName, LocationsGroup, LocationsDetail, VoucherCode, ScanMethod,
         Action, ResultStatus, ValueAmt, VoucherExpiryDate, VoucherIssueDate,
         CoreApiHttpStatus, CoreApiMessage, ClientIp, ConnectionName, CreatedDate)
      VALUES
        (@userId, @userName, @locationsGroup, @locationsDetail, @voucherCode, @scanMethod,
         @action, @resultStatus, @valueAmt, @expiryDate, @issueDate,
         @httpStatus, @message, @clientIp, @connectionName, GETDATE())
    `);
}

module.exports = { checkVoucher, redeemVoucher, redeemVoucherBatch, testRedeemVoucher, MAX_BATCH_SIZE, assertUserHasCompany };

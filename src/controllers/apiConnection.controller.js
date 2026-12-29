const apiConnectionService = require('../services/apiConnectionService');
const { callDynamic } = require('../services/dynamicCoreApiClient');
const voucherService = require('../services/voucherService');
const auditLogService = require('../services/auditLogService');

async function list(req, res, next) {
  try {
    res.json({ success: true, data: await apiConnectionService.list() });
  } catch (err) {
    next(err);
  }
}

async function getById(req, res, next) {
  try {
    const data = await apiConnectionService.getById(req.params.id);
    if (!data) return res.status(404).json({ success: false, message: 'Khong tim thay ket noi' });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getDefaults(req, res) {
  res.json({ success: true, data: apiConnectionService.getDefaults() });
}

function validateBody(body, res) {
  if (!body.name || !body.baseUrl || !body.checkPath || !body.redeemPath) {
    res.status(400).json({ success: false, message: 'Thieu name, baseUrl, checkPath hoac redeemPath' });
    return false;
  }
  return true;
}

async function create(req, res, next) {
  try {
    if (!validateBody(req.body, res)) return;
    const caError = apiConnectionService.validateCustomCaCert(req.body.customCaCert);
    if (caError) return res.status(400).json({ success: false, message: caError });
    const filterError = apiConnectionService.validateCodePrefixFilterConfig(req.body);
    if (filterError) return res.status(400).json({ success: false, message: filterError });
    const id = await apiConnectionService.create({ ...req.body, updatedBy: req.user.username });
    await auditLogService.log({
      actorUsername: req.user.username,
      action: 'CREATE_API_CONNECTION',
      targetUsername: req.body.name,
      // L6: KHONG BAO GIO ghi secret (token/mat khau) vao audit log, ke ca dang da ma hoa - chi
      // ghi cac truong khong nhay cam (ten, baseUrl) de biet duoc "cai gi" thay doi.
      detail: { before: null, after: { id, baseUrl: req.body.baseUrl } },
    });
    res.status(201).json({ success: true, data: { id } });
  } catch (err) {
    next(err);
  }
}

async function update(req, res, next) {
  try {
    if (!validateBody(req.body, res)) return;
    const caError = apiConnectionService.validateCustomCaCert(req.body.customCaCert);
    if (caError) return res.status(400).json({ success: false, message: caError });
    const filterError = apiConnectionService.validateCodePrefixFilterConfig(req.body);
    if (filterError) return res.status(400).json({ success: false, message: filterError });
    // L6: getById() tra ve DTO da mask secret - an toan de ghi vao audit log. Lay TRUOC khi sua.
    const before = await apiConnectionService.getById(req.params.id);
    await apiConnectionService.update(req.params.id, { ...req.body, updatedBy: req.user.username });
    await auditLogService.log({
      actorUsername: req.user.username,
      action: 'UPDATE_API_CONNECTION',
      targetUsername: req.body.name,
      detail: {
        before: before ? { name: before.name, baseUrl: before.baseUrl } : null,
        after: { id: req.params.id, baseUrl: req.body.baseUrl },
      },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

async function activate(req, res, next) {
  try {
    // L6: biet duoc ket noi nao dang active TRUOC do (co the KHONG co, neu day la lan dau kich
    // hoat) de ghi vao audit log - quan trong vi day la thao tac co the doi Core API dang dung
    // cho toan bo luong kiem tra/thu hoi voucher.
    const allConnections = await apiConnectionService.list();
    const previouslyActive = allConnections.find((c) => c.isActive);
    await apiConnectionService.activate(req.params.id);
    await auditLogService.log({
      actorUsername: req.user.username,
      action: 'ACTIVATE_API_CONNECTION',
      targetUsername: String(req.params.id),
      detail: {
        before: previouslyActive ? { id: previouslyActive.id, name: previouslyActive.name } : null,
        after: { id: req.params.id },
      },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

/**
 * Khoa/mo khoa 1 ket noi (nut "Khoa"/"Mo khoa" tren man hinh "Ket noi API") - xem ghi chu chi
 * tiet tai apiConnectionService.js#setLocked va coreVoucherService.js#resolveConnection (diem
 * chan thuc su khi dung ket noi, khong chi an di tren danh sach).
 */
async function setLocked(req, res, next, locked) {
  try {
    const before = await apiConnectionService.getById(req.params.id);
    if (!before) return res.status(404).json({ success: false, message: 'Khong tim thay ket noi' });
    await apiConnectionService.setLocked(req.params.id, locked);
    await auditLogService.log({
      actorUsername: req.user.username,
      action: locked ? 'LOCK_API_CONNECTION' : 'UNLOCK_API_CONNECTION',
      targetUsername: before.name,
      detail: { before: { id: before.id, isLocked: before.isLocked }, after: { id: before.id, isLocked: locked } },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

async function remove(req, res, next) {
  try {
    // L6: lay trang thai TRUOC KHI xoa (ten/baseUrl) de ghi vao audit log - sau khi xoa se
    // khong con truy van lai duoc nua.
    const before = await apiConnectionService.getById(req.params.id);
    await apiConnectionService.remove(req.params.id);
    await auditLogService.log({
      actorUsername: req.user.username,
      action: 'DELETE_API_CONNECTION',
      targetUsername: String(req.params.id),
      detail: { before: before ? { name: before.name, baseUrl: before.baseUrl } : null, after: null },
    });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
}

/**
 * Xac dinh cau hinh se dung de test, uu tien du lieu MOI NHAT tren form (de admin
 * test duoc ngay trong luc dang chinh sua, chua can bam Luu):
 * - Chi co `connection` (dang tao moi / chua luu): dung nguyen draft tu form.
 * - Chi co `connectionId`: dung dung cau hinh da luu (bao gom secret da giai ma).
 * - Ca hai: dang sua 1 ket noi da luu -> lay secret da luu lam nen, de cac truong
 *   secret tren form dang de trong (nghia la "giu nguyen"), nhung moi truong khac
 *   (path/method/mapping/body template...) luon lay theo gia tri MOI NHAT tren form.
 */
async function resolveTestConnection(req, res) {
  const overrides = req.body.connection ? apiConnectionService.resolveDraftConfig(req.body.connection) : null;

  if (req.body.connectionId) {
    const saved = await apiConnectionService.getByIdDecrypted(req.body.connectionId);
    if (!saved) {
      res.status(404).json({ success: false, message: 'Khong tim thay ket noi da luu' });
      return null;
    }
    if (!overrides) return saved;

    const merged = { ...saved, ...overrides, id: saved.id };
    if (!req.body.connection.authToken) merged.authToken = saved.authToken;
    if (!req.body.connection.basicPassword) merged.basicPassword = saved.basicPassword;
    return merged;
  }

  if (overrides) return overrides;

  res.status(400).json({ success: false, message: 'Thieu connectionId hoac connection (cau hinh nhap tren form)' });
  return null;
}

/**
 * Theo yeu cau nguoi dung (sau khi phat hien qua "Test kiem tra" van kiem tra duoc 1 ma dang bi
 * loai tru): CA 2 cong cu test ("Test kiem tra" la ngon_doc, "Test thu hoi" tieu that) deu PHAI
 * tuan theo dung cau hinh loc tien to dang ap dung cho ket noi, giong het luong quet/thu hoi
 * thuc te (xem voucherService.js#checkPrefixFilter) - de 2 man hinh test duoc CHINH tinh nang
 * loc nay cho dung nhu khi dung that, khong con lech hanh vi giua "test" va "that".
 */
function respondIfPrefixFiltered(connection, voucherCode, res) {
  const blocked = apiConnectionService.matchPrefixFilter(connection, voucherCode);
  if (!blocked) return false;
  res.status(400).json({
    success: false,
    message:
      blocked.mode === 'INCLUDE'
        ? `Ma khong trung tien to nao duoc chap nhan (${blocked.allowedPrefixes.join(', ')}) - tu choi test de dung cau hinh loc hien tai cua ket noi.`
        : `Ma trung tien to bi loai tru "${blocked.matchedPrefix}" - tu choi test de dung cau hinh loc hien tai cua ket noi.`,
  });
  return true;
}

/** Test kiem tra voucher (an toan - chi doc, khong lam thay doi trang thai voucher that). */
async function testCheck(req, res, next) {
  try {
    const voucherCode = (req.body.voucherCode || '').trim();
    if (!voucherCode) return res.status(400).json({ success: false, message: 'Thieu voucherCode de test' });

    const connection = await resolveTestConnection(req, res);
    if (!connection) return;
    if (respondIfPrefixFiltered(connection, voucherCode, res)) return;

    try {
      const result = await callDynamic(connection, 'check', { code: voucherCode });
      await apiConnectionService.logTest({
        connectionId: connection.id,
        action: 'CHECK',
        voucherCode,
        requestUrl: result.requestUrl,
        httpStatus: result.httpStatus,
        latencyMs: result.latencyMs,
        success: true,
        rawResponse: result.raw,
        normalizedResult: result.normalized,
        testedBy: req.user.username,
      });
      res.json({ success: true, data: result });
    } catch (callErr) {
      await apiConnectionService.logTest({
        connectionId: connection.id,
        action: 'CHECK',
        voucherCode,
        requestUrl: callErr.requestUrl,
        latencyMs: callErr.latencyMs,
        success: false,
        errorMessage: callErr.message,
        testedBy: req.user.username,
      });
      res.status(502).json({ success: false, message: `Goi Core API that bai: ${callErr.message}`, requestUrl: callErr.requestUrl });
    }
  } catch (err) {
    next(err);
  }
}

/**
 * Test THU HOI voucher that (se lam thay doi trang thai voucher tren Core system that su).
 * Bat buoc client gui confirmRedeem = true de tranh bam nham lam mat voucher that cua doi tac/khach hang.
 * Core tru that thi ghi vao bao cao dung ten nguoi bam - xem voucherService.js#testRedeemVoucher.
 */
async function testRedeem(req, res, next) {
  try {
    const voucherCode = (req.body.voucherCode || '').trim();
    if (!voucherCode) return res.status(400).json({ success: false, message: 'Thieu voucherCode de test' });
    if (req.body.confirmRedeem !== true) {
      return res.status(400).json({
        success: false,
        message: 'Test thu hoi se tieu voucher THAT tren he thong Core. Gui confirmRedeem = true de xac nhan.',
      });
    }

    const connection = await resolveTestConnection(req, res);
    if (!connection) return;
    if (respondIfPrefixFiltered(connection, voucherCode, res)) return;

    // Goi Core theo cau hinh dang test + ghi log test cho TUNG lan goi (kiem tra lan thu hoi).
    const callCore = async (phase, vars) => {
      const entry = { connectionId: connection.id, action: phase.toUpperCase(), voucherCode, testedBy: req.user.username };
      try {
        const result = await callDynamic(connection, phase, vars);
        await apiConnectionService.logTest({
          ...entry,
          requestUrl: result.requestUrl,
          httpStatus: result.httpStatus,
          latencyMs: result.latencyMs,
          success: true,
          rawResponse: result.raw,
          normalizedResult: result.normalized,
        });
        return result;
      } catch (callErr) {
        await apiConnectionService.logTest({ ...entry, requestUrl: callErr.requestUrl, latencyMs: callErr.latencyMs, success: false, errorMessage: callErr.message });
        callErr.statusCode = 502;
        callErr.publicMessage = `Goi Core API that bai: ${callErr.message}`;
        throw callErr;
      }
    };

    const { result, transNum } = await voucherService.testRedeemVoucher({ voucherCode, user: req.user, clientIp: req.ip, connection, callCore });
    if (transNum) {
      await auditLogService.log({
        actorUsername: req.user.username,
        action: 'TEST_REDEEM_VOUCHER',
        targetUsername: voucherCode,
        detail: { before: null, after: { transNum, connectionName: connection.name } },
      });
    }
    // result rong khi mat phan hoi thu hoi nhung hoi lai thay Core da tru.
    const data = result || { httpStatus: null, normalized: { message: 'Core không trả lời kịp nhưng voucher đã bị trừ' }, raw: null };
    res.json({ success: true, data: { ...data, recorded: transNum ? { transNum, userName: req.user.fullName || req.user.username } : null } });
  } catch (err) {
    next(err);
  }
}

module.exports = { list, getById, getDefaults, create, update, activate, setLocked, remove, testCheck, testRedeem };

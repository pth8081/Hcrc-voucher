const express = require('express');
const { authenticate } = require('../middleware/auth');
const { requireFeature } = require('../middleware/requireFeature');
const controller = require('../controllers/voucher.controller');

const router = express.Router();
router.use(authenticate);
router.get('/systems', requireFeature('canRedeemVoucher'), controller.systems);
router.get('/scan-eligibility', requireFeature('canRedeemVoucher'), controller.scanEligibility);
router.post('/scan-rejected', requireFeature('canRedeemVoucher'), controller.scanRejected);
router.post('/check', requireFeature('canRedeemVoucher'), controller.check);
router.post('/redeem', requireFeature('canRedeemVoucher'), controller.redeem);
router.post('/redeem-batch', requireFeature('canRedeemVoucher'), controller.redeemBatch);

module.exports = router;

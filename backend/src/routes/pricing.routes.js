const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/pricing.controller');
const { authenticate } = require('../middlewares/auth.middleware');
const { authorizeRole } = require('../middlewares/role.middleware');

router.use(authenticate, authorizeRole('ADMIN'));

router.get('/settings', ctrl.getSettings);
router.put('/settings', ctrl.updateSettings);
router.get('/packs', ctrl.listPacks);
router.put('/packs/product-names', ctrl.updateProductNames);

module.exports = router;

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/config.controller');
const { authenticate } = require('../middlewares/auth.middleware');
const { authorizeRole } = require('../middlewares/role.middleware');

router.use(authenticate);
router.get('/pos-settings', ctrl.getPosSettings);                       // any logged-in user
router.put('/pos-settings', authorizeRole('ADMIN'), ctrl.updatePosSettings);

module.exports = router;

const pricing = require('../services/customerPricing.service');

exports.getSettings = async (req, res, next) => {
  try { res.json({ success: true, data: await pricing.getSettings() }); } catch (e) { next(e); }
};
exports.updateSettings = async (req, res, next) => {
  try {
    const userId = req.user?._id ?? req.user?.id ?? null;
    res.json({ success: true, data: await pricing.updateSettings(req.body, userId) });
  } catch (e) { next(e); }
};
exports.listPacks = async (req, res, next) => {
  try { res.json({ success: true, data: await pricing.listPacks() }); } catch (e) { next(e); }
};
exports.updateProductNames = async (req, res, next) => {
  try { res.json({ success: true, data: await pricing.updateProductNames(req.body?.items) }); } catch (e) { next(e); }
};

const configService = require('../services/systemConfig.service');

exports.getPosSettings = async (req, res, next) => {
  try { res.json({ success: true, data: await configService.getPosSettings() }); } catch (e) { next(e); }
};

exports.updatePosSettings = async (req, res, next) => {
  try {
    const userId = req.user?._id ?? req.user?.id ?? null;
    res.json({ success: true, data: await configService.updatePosSettings(req.body, userId) });
  } catch (e) { next(e); }
};

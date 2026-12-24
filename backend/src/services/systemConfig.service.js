// services/systemConfig.service.js
const SystemConfig = require('../models/SystemConfig');

const KEY_NEGATIVE_STOCK = 'pos.allowNegativeStock';
const KEY_AUTO_PRINT = 'pos.autoPrintReceipts';

const getValue = async (key, fallback = null) => {
  const doc = await SystemConfig.findOne({ key }).lean();
  return doc && doc.value !== undefined && doc.value !== null ? doc.value : fallback;
};

const setValue = (key, value, userId = null) =>
  SystemConfig.findOneAndUpdate(
    { key },
    { $set: { value, updated_by: userId } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

// true = a sale may take stock below zero. Default false.
const isNegativeStockAllowed = async () => (await getValue(KEY_NEGATIVE_STOCK, false)) === true;

// true = the 3 thermal receipts (customer, store room, office copy) print by themselves when a sale is saved.
// Default false: receipts are printed by hand from the Print button in the sales list.
const isAutoPrintEnabled = async () => (await getValue(KEY_AUTO_PRINT, false)) === true;

const getPosSettings = async () => ({
  allowNegativeStock: await isNegativeStockAllowed(),
  autoPrintReceipts: await isAutoPrintEnabled(),
});

const updatePosSettings = async (body = {}, userId) => {
  const { allowNegativeStock, autoPrintReceipts } = body;
  const hasNeg = allowNegativeStock !== undefined;
  const hasAuto = autoPrintReceipts !== undefined;
  if (!hasNeg && !hasAuto)
    throw Object.assign(new Error('Nothing to update'), { statusCode: 422 });
  if (hasNeg && typeof allowNegativeStock !== 'boolean')
    throw Object.assign(new Error('allowNegativeStock must be true or false'), { statusCode: 422 });
  if (hasAuto && typeof autoPrintReceipts !== 'boolean')
    throw Object.assign(new Error('autoPrintReceipts must be true or false'), { statusCode: 422 });
  if (hasNeg) await setValue(KEY_NEGATIVE_STOCK, allowNegativeStock, userId);
  if (hasAuto) await setValue(KEY_AUTO_PRINT, autoPrintReceipts, userId);
  return getPosSettings();
};

module.exports = { getValue, setValue, isNegativeStockAllowed, isAutoPrintEnabled, getPosSettings, updatePosSettings };

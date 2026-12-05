// services/systemConfig.service.js
const SystemConfig = require('../models/SystemConfig');

const KEY_NEGATIVE_STOCK = 'pos.allowNegativeStock';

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

const getPosSettings = async () => ({ allowNegativeStock: await isNegativeStockAllowed() });

const updatePosSettings = async ({ allowNegativeStock }, userId) => {
  if (typeof allowNegativeStock !== 'boolean')
    throw Object.assign(new Error('allowNegativeStock must be true or false'), { statusCode: 422 });
  await setValue(KEY_NEGATIVE_STOCK, allowNegativeStock, userId);
  return getPosSettings();
};

module.exports = { getValue, setValue, isNegativeStockAllowed, getPosSettings, updatePosSettings };

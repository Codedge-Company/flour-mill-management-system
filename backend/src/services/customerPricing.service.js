// services/customerPricing.service.js
// Customer special prices worked out from one price (the price formula).
//
//   pack price = (1KG price + extra for that size) x pack kg
//   1KG price  = pack price / pack kg - extra for that size      (kept to 4 decimals)
//
// Only pack prices are rounded. "Extra" per size comes from the pricing settings
// (SystemConfig key "pricing.formula"). weight_kg is always in kg (400 g = 0.4).
const PackType = require('../models/PackType');
const Customer = require('../models/Customer');
const CustomerPriceRule = require('../models/CustomerPriceRule');
const systemConfig = require('./systemConfig.service');
const logger = require('../utils/logger');

const KEY = 'pricing.formula';
const DEFAULTS = { autoCalculate: true, roundWhole: true, extras: {} };

// ── Pure maths (no database) ────────────────────────────────────────────────
const round4 = (n) => Math.round(n * 10000) / 10000;
const sizeKey = (kg) => String(round4(Number(kg)));          // 5 -> "5", 0.4 -> "0.4"
const gramsToKg = (g) => round4(Number(g) / 1000);

const extraFor = (settings, kg) => {
  const v = Number(settings?.extras?.[sizeKey(kg)] ?? 0);
  return Number.isFinite(v) ? v : 0;
};

// 1KG price -> price of a pack
const packPriceFromBase = (base, kg, settings) => {
  const raw = (Number(base) + extraFor(settings, kg)) * Number(kg);
  return settings?.roundWhole === false ? Math.round(raw * 100) / 100 : Math.round(raw);
};

// price of a pack -> 1KG price (4 decimals, not rounded to rupees)
const baseFromPackPrice = (price, kg, settings) =>
  round4(Number(price) / Number(kg) - extraFor(settings, kg));

// ── Settings ────────────────────────────────────────────────────────────────
const getSettings = async () => {
  const v = (await systemConfig.getValue(KEY, null)) || {};
  return {
    autoCalculate: v.autoCalculate !== false,
    roundWhole: v.roundWhole !== false,
    extras: v.extras && typeof v.extras === 'object' ? v.extras : {},
  };
};

const updateSettings = async (body, userId = null) => {
  const bad = (m) => Object.assign(new Error(m), { statusCode: 422 });
  if (typeof body?.autoCalculate !== 'boolean') throw bad('autoCalculate must be true or false');
  if (typeof body?.roundWhole !== 'boolean') throw bad('roundWhole must be true or false');
  const extras = {};
  for (const [k, v] of Object.entries(body.extras || {})) {
    const kg = Number(k); const n = Number(v);
    if (!(kg > 0) || !Number.isFinite(n) || Math.abs(n) > 100000) throw bad(`Invalid extra for size ${k}`);
    extras[sizeKey(kg)] = n;
  }
  await systemConfig.setValue(KEY, { autoCalculate: body.autoCalculate, roundWhole: body.roundWhole, extras }, userId);
  return getSettings();
};

// ── Product groups (admin) ──────────────────────────────────────────────────
const listPacks = () => PackType.find().sort({ product_name: 1, weight_kg: 1 }).lean();

const updateProductNames = async (items) => {
  if (!Array.isArray(items)) throw Object.assign(new Error('items must be a list'), { statusCode: 422 });
  const ops = items.map((i) => ({
    updateOne: { filter: { _id: i.pack_type_id }, update: { $set: { product_name: String(i.product_name ?? '').trim().toUpperCase() } } },
  }));
  if (ops.length) await PackType.bulkWrite(ops);
  return listPacks();
};

// ── Saving prices for a customer ────────────────────────────────────────────
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Deactivate the old active rule and add a new one. Nothing is written if it would be the same.
async function upsertRule(customerId, pack, price, source, base) {
  const entry = {
    pack_type_id: String(pack._id), pack_name: pack.pack_name, weight_kg: pack.weight_kg,
    unit_price: price, source, changed: true,
  };
  const old = await CustomerPriceRule.findOne({ customer_id: customerId, pack_type_id: pack._id, is_active: true })
    .sort({ effective_from: -1 });
  if (old && Math.abs(old.unit_sell_price - price) < 0.005 && (old.source || 'manual') === source) {
    if (source === 'auto' && old.base_1kg_price !== base) { old.base_1kg_price = base; await old.save(); }
    return { ...entry, changed: false };
  }
  await CustomerPriceRule.updateMany({ customer_id: customerId, pack_type_id: pack._id, is_active: true }, { is_active: false });
  await CustomerPriceRule.create({
    customer_id: customerId, pack_type_id: pack._id, unit_sell_price: price,
    effective_from: new Date(), is_active: true, source, base_1kg_price: source === 'auto' ? base : null,
  });
  return entry;
}

// One edited price -> rules for the edited size (and the other sizes of the product)
async function applyOne(customerId, pack, price, settings) {
  const kg = Number(pack.weight_kg);
  const product = (pack.product_name || '').trim();
  // No rule possible: auto calculate is off, pack has no product group, or no weight
  if (!settings.autoCalculate || !product || !(kg > 0)) {
    return [await upsertRule(customerId, pack, price, 'manual', null)];
  }
  const base = baseFromPackPrice(price, kg, settings);
  const group = await PackType.find({
    product_name: { $regex: `^${escapeRe(product)}$`, $options: 'i' },
    is_active: { $ne: false },
  }).sort({ weight_kg: 1 });
  const out = [];
  for (const p of group) {
    if (String(p._id) === String(pack._id)) {
      out.push(await upsertRule(customerId, p, price, 'auto', base));      // the size the cashier edited
      continue;
    }
    const pkg = Number(p.weight_kg);
    if (!(pkg > 0)) continue;
    const existing = await CustomerPriceRule.findOne({ customer_id: customerId, pack_type_id: p._id, is_active: true })
      .sort({ effective_from: -1 });
    if (existing && (existing.source || 'manual') === 'manual') {         // typed by hand: keep it
      out.push({ pack_type_id: String(p._id), pack_name: p.pack_name, weight_kg: p.weight_kg,
        unit_price: existing.unit_sell_price, source: 'manual', changed: false });
      continue;
    }
    out.push(await upsertRule(customerId, p, packPriceFromBase(base, pkg, settings), 'auto', base));
  }
  return out;
}

/**
 * items: [{ pack_type_id, unit_price }] (only the lines the cashier ticked).
 * Never throws: problems go into `errors`. Two sizes of the same product in one sale: the first one is used.
 */
async function applyFromSale(customerId, items) {
  const result = { saved: [], errors: [] };
  try {
    const customer = await Customer.findById(customerId).lean();
    if (!customer) return result;
    if (customer.is_walk_in) return result;                // walk-in customer never gets rules
    const settings = await getSettings();
    const done = new Set();
    for (const it of items || []) {
      try {
        const price = Number(it.unit_price);
        if (!(price > 0)) continue;
        const pack = await PackType.findById(it.pack_type_id);
        if (!pack) continue;
        const group = (pack.product_name || '').trim().toLowerCase();
        const gk = group ? `g:${group}` : `p:${pack._id}`;
        if (done.has(gk)) continue;                        // first edited size of a product wins
        done.add(gk);
        result.saved.push(...(await applyOne(customer._id, pack, price, settings)));
      } catch (e) {
        logger.error(`Customer price save failed: ${e.message}`);
        result.errors.push({ pack_type_id: it.pack_type_id, message: e.message });
      }
    }
  } catch (e) {
    logger.error(`Customer price save failed: ${e.message}`);
    result.errors.push({ message: e.message });
  }
  return result;
}

module.exports = {
  round4, sizeKey, gramsToKg, packPriceFromBase, baseFromPackPrice,
  getSettings, updateSettings, listPacks, updateProductNames, applyFromSale, DEFAULTS,
};

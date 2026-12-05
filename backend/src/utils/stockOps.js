// utils/stockOps.js
// Atomic stock deduct / restore for packed products (Inventory.stock_qty) + stock log.
//
//  - setting OFF: a line is deducted only if stock_qty >= qty (one atomic update, so two PCs
//    selling the last bags at the same time can never oversell). If any line fails, the lines
//    already deducted are put back and the whole sale is rejected.
//  - setting ON : the line is always deducted, stock may go below zero; a warning is returned.
const Inventory = require('../models/Inventory');
const PackType = require('../models/PackType');
const StockLog = require('../models/StockLog');
const configService = require('../services/systemConfig.service');

const num = (v) => Math.round(Number(v) * 1000) / 1000;

// Logging must never break a sale
const logStock = async (entries) => {
  try {
    const rows = (Array.isArray(entries) ? entries : [entries]).filter(Boolean);
    if (rows.length) await StockLog.insertMany(rows);
  } catch (err) {
    console.error('[StockLog] failed to write:', err.message);
  }
};

const packLabel = async (pack_type_id) => {
  try {
    const p = await PackType.findById(pack_type_id).select('pack_name weight_kg').lean();
    if (!p) return 'this pack';
    return p.weight_kg ? `${p.pack_name} (${p.weight_kg}kg)` : p.pack_name;
  } catch { return 'this pack'; }
};

// same pack on two lines -> one line
const mergeLines = (lines) => {
  const map = new Map();
  for (const l of lines || []) {
    const id = String(l.pack_type_id?._id ?? l.pack_type_id);
    map.set(id, (map.get(id) || 0) + Number(l.qty));
  }
  return [...map].map(([pack_type_id, qty]) => ({ pack_type_id, qty }));
};

/**
 * @param lines   [{ pack_type_id, qty }]
 * @param opts    { allowNegative?: boolean (default: read from settings), type, ref_type, ref_id, ref_no, user_id }
 * @returns       { warnings: [{ pack_type_id, name, requested, stockBefore, stockAfter }], after: {packId: qty} }
 */
const deductStock = async (lines, opts = {}) => {
  const allowNegative = opts.allowNegative ?? (await configService.isNegativeStockAllowed());
  const merged = mergeLines(lines);
  const done = [];                 // { pack_type_id, qty, before, after }
  const warnings = [];

  const rollback = async () => {
    for (const d of done.reverse()) {
      await Inventory.updateOne({ pack_type_id: d.pack_type_id }, { $inc: { stock_qty: d.qty } });
    }
  };

  for (const line of merged) {
    if (!(line.qty > 0)) {
      await rollback();
      throw Object.assign(new Error('Quantity must be greater than zero'), { statusCode: 422 });
    }
    const filter = allowNegative
      ? { pack_type_id: line.pack_type_id }
      : { pack_type_id: line.pack_type_id, stock_qty: { $gte: line.qty } };

    const inv = await Inventory.findOneAndUpdate(
      filter,
      { $inc: { stock_qty: -line.qty }, $set: { last_updated_at: new Date() } },
      { new: true }
    );

    if (!inv) {
      await rollback();
      const exists = await Inventory.findOne({ pack_type_id: line.pack_type_id }).lean();
      const name = await packLabel(line.pack_type_id);
      if (!exists)
        throw Object.assign(new Error(`No inventory record found for ${name}`), { statusCode: 400 });
      throw Object.assign(
        new Error(`Only ${num(exists.stock_qty)} left of ${name} (requested ${num(line.qty)})`),
        { statusCode: 400, code: 'INSUFFICIENT_STOCK' }
      );
    }

    const before = num(inv.stock_qty + line.qty);
    const after = num(inv.stock_qty);
    done.push({ pack_type_id: line.pack_type_id, qty: line.qty, before, after });
    if (after < 0) {
      warnings.push({
        pack_type_id: line.pack_type_id,
        name: await packLabel(line.pack_type_id),
        requested: num(line.qty), stockBefore: before, stockAfter: after,
      });
    }
  }

  await logStock(done.map((d) => ({
    pack_type_id: d.pack_type_id, type: opts.type || 'sale',
    qty_change: -d.qty, stock_before: d.before, stock_after: d.after,
    ref_type: opts.ref_type || null, ref_id: opts.ref_id || null, ref_no: opts.ref_no || '',
    note: opts.note || '', user_id: opts.user_id || null,
  })));

  const after = {};
  for (const d of done) after[String(d.pack_type_id)] = d.after;
  return { warnings, after, lines: merged };
};

/** Put stock back (cancel / delete / edit). Always allowed. Call it only after you have
 *  claimed the sale atomically so it runs once. */
const restoreStock = async (lines, opts = {}) => {
  const merged = mergeLines(lines);
  const entries = [];
  for (const line of merged) {
    const inv = await Inventory.findOneAndUpdate(
      { pack_type_id: line.pack_type_id },
      { $inc: { stock_qty: line.qty }, $set: { last_updated_at: new Date() } },
      { new: true }
    );
    if (!inv) continue;
    entries.push({
      pack_type_id: line.pack_type_id, type: opts.type || 'sale_cancel',
      qty_change: line.qty, stock_before: num(inv.stock_qty - line.qty), stock_after: num(inv.stock_qty),
      ref_type: opts.ref_type || null, ref_id: opts.ref_id || null, ref_no: opts.ref_no || '',
      note: opts.note || '', user_id: opts.user_id || null,
    });
  }
  await logStock(entries);
  return merged;
};

module.exports = { deductStock, restoreStock, logStock, mergeLines };

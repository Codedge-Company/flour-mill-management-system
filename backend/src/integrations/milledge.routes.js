// src/integrations/milledge.routes.js — MillEdge Cash (rice mill cash drawer) → Flour Mill
//
// The MillEdge server (same VPS) calls these with header X-Integration-Key.
// The key is in .env on BOTH servers: MILLEDGE_INTEGRATION_KEY (here) = FLOUR_API_KEY (MillEdge).
//
//   GET  /api/integration/milledge/products       active packs + walk-in price + stock + below-stock setting
//   POST /api/integration/milledge/sales          { ref, receipt_no, cashier, drawer, sold_at, items:[{ pack_type_id, qty, unit_price }] }
//        → a CASH sale for the walk-in customer. The same ref twice gives back the same sale.
//   POST /api/integration/milledge/sales/:ref/cancel  { reason } → cancels it (stock back). Twice is fine.
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const PackType = require('../models/PackType');
const Inventory = require('../models/Inventory');
const Customer = require('../models/Customer');
const Sale = require('../models/Sale');
const User = require('../models/User');
const salesService = require('../services/sales.service');
const defaultPriceService = require('../services/defaultPrice.service');
const configService = require('../services/systemConfig.service');

const router = express.Router();
const KEY = process.env.MILLEDGE_INTEGRATION_KEY || '';

// ── Key check (constant time) ──
router.use((req, res, next) => {
  if (!KEY || KEY.length < 24) return res.status(503).json({ success: false, message: 'MILLEDGE_INTEGRATION_KEY is not set on the Flour Mill server' });
  const got = Buffer.from(String(req.headers['x-integration-key'] || ''));
  const want = Buffer.from(KEY);
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    return res.status(401).json({ success: false, message: 'Wrong integration key' });
  }
  next();
});

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error('[MillEdge]', err.message);
  fail(res, err.statusCode || 500, err.message || 'Error');
});

// The user shown as "created by" on these sales
let botUser = null;
const cashUser = async () => {
  if (botUser) return botUser;
  botUser = await User.findOne({ username: 'milledge-cash' });
  if (!botUser) {
    botUser = await User.create({
      full_name: 'MillEdge Cash (rice mill counter)',
      username: 'milledge-cash',
      password_hash: await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10), // nobody logs in with it
      role: 'SALES',
    });
  }
  return botUser;
};

// The walk-in (retail) customer
const walkIn = async () => {
  let c = await Customer.findOne({ is_walk_in: true }).sort({ created_at: 1 });
  if (!c) {
    const { generateSequence } = require('../utils/sequence');
    c = await Customer.create({ customer_code: await generateSequence('CUS'), name: 'Walk-in (Cash drawer)', is_walk_in: true, notes: 'Sales from the MillEdge cash drawer' });
  }
  return c;
};

const priceOf = async (packId) => {
  try { return await defaultPriceService.getLatestPrice(packId); } catch (_) { return null; }
};

// ── Products ──
router.get('/products', wrap(async (req, res) => {
  const packs = await PackType.find({ is_active: true }).sort({ product_name: 1, weight_kg: 1 }).lean();
  const stock = await Inventory.find({ pack_type_id: { $in: packs.map((p) => p._id) } }).lean();
  const stockOf = new Map(stock.map((s) => [String(s.pack_type_id), s.stock_qty]));
  const products = [];
  for (const p of packs) {
    products.push({
      id: String(p._id),
      name: p.pack_name,
      product: p.product_name || '',
      weightKg: p.weight_kg,
      price: await priceOf(p._id),
      stock: stockOf.has(String(p._id)) ? stockOf.get(String(p._id)) : null,
    });
  }
  res.json({ success: true, data: { products, allowNegativeStock: await configService.isNegativeStockAllowed(), at: new Date() } });
}));

// ── Sale ──
router.post('/sales', wrap(async (req, res) => {
  const b = req.body || {};
  const ref = String(b.ref || '').trim();
  if (ref.length < 8 || ref.length > 80) return fail(res, 422, 'ref is missing');
  const existing = await Sale.findOne({ external_ref: ref }).lean();
  if (existing) return res.json({ success: true, duplicate: true, data: { sale_id: existing._id, sale_no: existing.sale_no, status: existing.status } });

  const items = (Array.isArray(b.items) ? b.items : []).map((i) => ({
    pack_type_id: String(i.pack_type_id || ''),
    qty: Number(i.qty),
    unit_price_sold: Math.round(Number(i.unit_price) * 100) / 100,
  }));
  if (!items.length) return fail(res, 422, 'No items');
  for (const i of items) {
    if (!mongoose.Types.ObjectId.isValid(i.pack_type_id)) return fail(res, 422, 'Unknown pack');
    if (!(i.qty > 0) || !Number.isInteger(i.qty)) return fail(res, 422, 'Quantity must be a whole number above 0');
    if (!(i.unit_price_sold > 0)) return fail(res, 422, 'Price must be above 0');
  }

  const [user, customer] = await Promise.all([cashUser(), walkIn()]);
  const soldAt = b.sold_at ? new Date(b.sold_at) : new Date();
  try {
    const sale = await salesService.createSale({
      customer_id: customer._id,
      payment_method: 'CASH',
      sale_datetime: Number.isNaN(soldAt.getTime()) ? undefined : soldAt,
      items,
      use_default_price: false,
      force_stock: true, // paid at the counter already — never refuse for stock
      external: {
        external_ref: ref,
        source: 'MILLEDGE_CASH',
        source_note: [b.receipt_no, b.drawer, b.cashier].filter(Boolean).join(' · ').slice(0, 120),
      },
    }, user);
    res.status(201).json({ success: true, data: { sale_id: sale._id, sale_no: sale.sale_no, status: sale.status, total: sale.total_revenue, below_stock: !!sale.sold_below_stock } });
  } catch (err) {
    if (err.code === 11000) {
      const s = await Sale.findOne({ external_ref: ref }).lean();
      if (s) return res.json({ success: true, duplicate: true, data: { sale_id: s._id, sale_no: s.sale_no, status: s.status } });
    }
    throw err;
  }
}));

// ── Cancel (cash reversal) ──
router.post('/sales/:ref/cancel', wrap(async (req, res) => {
  const s = await Sale.findOne({ external_ref: String(req.params.ref) });
  if (!s) return fail(res, 404, 'Sale not found');
  if (s.status === 'CANCELLED') return res.json({ success: true, duplicate: true, data: { sale_no: s.sale_no, status: s.status } });
  try {
    await salesService.cancelSale(s._id);
  } catch (err) {
    if (err.statusCode !== 409) throw err; // already cancelled just now
  }
  const reason = String(req.body?.reason || '').slice(0, 200);
  if (reason) await Sale.updateOne({ _id: s._id }, { $set: { source_note: `${s.source_note || ''} · cancelled: ${reason}`.slice(0, 200) } });
  res.json({ success: true, data: { sale_no: s.sale_no, status: 'CANCELLED' } });
}));

module.exports = router;

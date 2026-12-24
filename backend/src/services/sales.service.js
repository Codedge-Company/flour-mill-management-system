const fs = require('fs');
const mongoose = require('mongoose');
const Sale = require('../models/Sale');
const Inventory = require('../models/Inventory');
const StockThreshold = require('../models/StockThreshold');
const User = require('../models/User');
const PackType = require('../models/PackType');
const notificationService = require('./notification.service');
const customerPriceRuleService = require('./customerPriceRule.service');
const defaultPriceService = require('./defaultPrice.service');
const costService = require('./cost.service');
const { calculateProfit } = require('../utils/calculateProfit');
const { generateSequence } = require('../utils/sequence');
const Payment = require('../models/Payment');
const advanceService = require('./advance.service');
const { deductStock, restoreStock } = require('../utils/stockOps');
const { notifyLowStock, sendWhatsApp, sendWhatsAppDocument } = require('./whatsapp.service');
const { formatPhoneForWhatsApp } = require('../utils/phone');
const invoicePrinterService = require('./invoicePrinter.service');
const { resolveSaleDatetime, resolveEditedSaleDatetime } = require('../utils/saleDate');

// ── Helpers ───────────────────────────────────────────────────────────────────

const resolveUnitPrice = async (customer_id, pack_type_id) => {
    const special = await customerPriceRuleService.resolvePrice(customer_id, pack_type_id);
    if (special !== null) return special;
    return defaultPriceService.getLatestPrice(pack_type_id);
};

const derivePaymentStatus = (payment_method) =>
    payment_method === 'CREDIT' ? 'PENDING' : 'PAID';

const triggerLowStockNotification = async (pack_type_id, newStockQty) => {
    const thresholdDoc = await StockThreshold.findOne({ pack_type_id });
    const threshold = thresholdDoc ? thresholdDoc.threshold_qty : 10;
    if (newStockQty > threshold) return;

    const adminUsers = await User.find({ role: { $in: ['ADMIN', 'MANAGER'] } });
    for (const admin of adminUsers) {
        try {
            await notificationService.createStockAlert(pack_type_id, newStockQty, null, threshold, admin._id);
        } catch (err) {
            console.error(`[LowStock] Failed to notify user ${admin._id}:`, err.message);
        }
    }

    try {
        const packType = await PackType.findById(pack_type_id).select('pack_name weight_kg').lean();
        await notifyLowStock({
            itemName: packType?.pack_name ?? 'Pack type',
            category: `Bag Stock${packType?.weight_kg ? ' — ' + packType.weight_kg + 'kg' : ''}`,
            currentQty: newStockQty,
            unit: 'bags',
            thresholdQty: threshold,
        });
    } catch (err) {
        console.error('[LowStock] WhatsApp notify failed:', err.message);
    }
};
// ── Create ────────────────────────────────────────────────────────────────────

// external:    extra fields saved on the sale (MillEdge Cash: external_ref, source, source_note)
// force_stock: always take the stock, even below zero (the money was already taken at the counter)
const createSale = async ({ customer_id, payment_method, sale_datetime, items, use_default_price = false, advance_amount = 0, external = null, force_stock = false }, user) => {
    if (!items || items.length === 0)
        throw Object.assign(new Error('Sale must have at least one item'), { statusCode: 422 });

    let total_revenue = 0, total_cost = 0;
    const resolvedItems = [];

    for (const item of items) {
        const { pack_type_id, qty, unit_price_sold: manualPrice } = item;

        // Stock is checked and deducted atomically further down (deductStock), which also
        // honours the "allow selling below stock" setting.
        let unit_price_sold;

        if (!use_default_price) {
            if (!manualPrice || manualPrice <= 0)
                throw Object.assign(
                    new Error(`unit_price_sold is required for item ${pack_type_id} when not using default pricing`),
                    { statusCode: 422 }
                );
            unit_price_sold = manualPrice;
        } else {
            unit_price_sold = await resolveUnitPrice(customer_id, pack_type_id, true);
        }

        const unit_cost_at_sale = await costService.getLatestCost(pack_type_id);
        const { line_revenue, line_cost, line_profit } = calculateProfit(qty, unit_price_sold, unit_cost_at_sale);

        resolvedItems.push({ pack_type_id, qty, unit_price_sold, unit_cost_at_sale, line_revenue, line_cost, line_profit });
        total_revenue += line_revenue;
        total_cost += line_cost;
    }

    const total_profit = parseFloat((total_revenue - total_cost).toFixed(2));

    // Using the customer's advance on this sale (CREDIT sales only) - checked BEFORE anything is saved
    const advanceToUse = Number(advance_amount) || 0;
    if (advanceToUse > 0) {
        if (payment_method !== 'CREDIT')
            throw Object.assign(new Error('Advance can only be used on CREDIT sales'), { statusCode: 422 });
        if (advanceToUse > total_revenue + 0.001)
            throw Object.assign(new Error('Advance amount is more than the sale total'), { statusCode: 422 });
        const available = await advanceService.getBalance(customer_id);
        if (advanceToUse > available + 0.001)
            throw Object.assign(new Error(`Advance amount exceeds the customer's advance balance (LKR ${available.toFixed(2)})`), { statusCode: 422 });
    }

    const sale_no = await generateSequence('SALE');
    const payment_status = derivePaymentStatus(payment_method);
    const saleId = new mongoose.Types.ObjectId();

    // Deduct stock first (atomic). OFF: rejects when stock is not enough. ON: may go below zero.
    const stock = await deductStock(resolvedItems, {
        type: 'sale', ref_type: 'Sale', ref_id: saleId, ref_no: sale_no, user_id: user._id,
        ...(force_stock ? { allowNegative: true } : {}),
    });

    let sale;
    try {
        sale = await Sale.create({
            _id: saleId,
            sale_no,
            customer_id,
            created_by_user_id: user._id,
            payment_method,
            payment_status,
            sale_datetime: resolveSaleDatetime(sale_datetime),
            total_revenue,
            total_cost,
            total_profit,
            items: resolvedItems,
            sold_below_stock: stock.warnings.length > 0,
            stockWarnings: stock.warnings,
            ...(external || {}),
        });
    } catch (err) {
        // the sale could not be saved - give the stock back
        await restoreStock(resolvedItems, { type: 'sale_cancel', ref_type: 'Sale', ref_id: saleId, ref_no: sale_no, note: 'sale save failed' });
        throw err;
    }

    for (const ri of resolvedItems) {
        const left = stock.after[String(ri.pack_type_id)];
        if (left !== undefined) {
            try { await triggerLowStockNotification(ri.pack_type_id, left); }
            catch (err) { console.error('[LowStock] notify error:', err.message); }
        }
    }

    if (advanceToUse > 0) {
        try {
            // lazy require: payment.service is only needed here
            await require('./payment.service').applyAdvance(
                { customer_id, amount: advanceToUse, sale_ids: [sale._id], notifyCustomer: false }, user
            );
        } catch (err) {
            // the sale itself is saved; it simply stays pending and the advance is untouched
            console.error('[Advance] could not apply advance to', sale.sale_no, '-', err.message);
        }
    }

    return Sale.findById(sale._id)
        .populate('customer_id', 'customer_code name phone')
        .populate('items.pack_type_id', 'pack_name weight_kg');
};

// ── Mark as Paid ──────────────────────────────────────────────────────────────

const markAsPaid = async (id) => {
    const sale = await Sale.findById(id);
    if (!sale)
        throw Object.assign(new Error('Sale not found'), { statusCode: 404 });
    if (sale.payment_method !== 'CREDIT')
        throw Object.assign(new Error('Only CREDIT sales can be marked as paid'), { statusCode: 400 });
    if (sale.payment_status === 'PAID')
        throw Object.assign(new Error('Payment is already marked as paid'), { statusCode: 409 });
    if (sale.status === 'CANCELLED')
        throw Object.assign(new Error('Cannot update payment on a cancelled sale'), { statusCode: 400 });

    sale.payment_status = 'PAID';
    await sale.save();

    return Sale.findById(sale._id)
        .populate('customer_id', 'customer_code name')
        .populate('created_by_user_id', 'full_name username')
        .populate('items.pack_type_id', 'pack_name weight_kg');
};

// ── Cancel ────────────────────────────────────────────────────────────────────

const cancelSale = async (id) => {
    const sale = await Sale.findById(id);
    if (!sale) throw Object.assign(new Error('Sale not found'), { statusCode: 404 });
    if (sale.status === 'CANCELLED') throw Object.assign(new Error('Sale is already cancelled'), { statusCode: 409 });

    // Claim the cancel atomically: only one request can flip SAVED -> CANCELLED,
    // so the stock below is given back exactly once.
    const claimed = await Sale.findOneAndUpdate(
        { _id: id, status: { $ne: 'CANCELLED' } },
        { $set: { status: 'CANCELLED', payment_status: 'PAID' } },
        { new: true }
    );
    if (!claimed) throw Object.assign(new Error('Sale is already cancelled'), { statusCode: 409 });

    await restoreStock(claimed.items, {
        type: 'sale_cancel', ref_type: 'Sale', ref_id: claimed._id, ref_no: claimed.sale_no,
    });

    await advanceService.releaseForSale(id);   // advance used on this sale goes back to the customer
    await Payment.deleteMany({ sale_id: id });
    return claimed.populate('customer_id items.pack_type_id');
};

// ── Delete ────────────────────────────────────────────────────────────────────

const remove = async (id) => {
    // findOneAndDelete is atomic, so the stock is given back only once
    const sale = await Sale.findOneAndDelete({ _id: id });
    if (!sale) throw Object.assign(new Error('Sale not found'), { statusCode: 404 });
    if (sale.status !== 'CANCELLED') {
        await restoreStock(sale.items, {
            type: 'sale_delete', ref_type: 'Sale', ref_id: sale._id, ref_no: sale.sale_no,
        });
    }
    await advanceService.releaseForSale(id);
    await Payment.deleteMany({ sale_id: id });
};

// ── Get all (for reports) ─────────────────────────────────────────────────────

const getAll = () => Sale.find()
    .populate('customer_id', 'customer_code name')
    .populate('created_by_user_id', 'full_name username')
    .populate('items.pack_type_id', 'pack_name weight_kg')
    .sort({ sale_datetime: -1 });

// ── Get by ID ─────────────────────────────────────────────────────────────────

const getById = async (id) => {
    const sale = await Sale.findById(id)
        .populate('customer_id')
        .populate('created_by_user_id', 'full_name username')
        .populate('items.pack_type_id');
    if (!sale) throw Object.assign(new Error('Sale not found'), { statusCode: 404 });
    return sale;
};

// ── Get paginated ─────────────────────────────────────────────────────────────

const getAllPaginated = async (page = 0, size = 20, filters = {}) => {
    const skip = page * size;

    const sortFieldMap = {
        saleNo: 'sale_no',
        saleDatetime: 'sale_datetime',
        totalRevenue: 'total_revenue',
        totalProfit: 'total_profit',
    };
    const sortField = sortFieldMap[filters.sortBy] ?? 'sale_no';
    const sortDir = filters.sortDir === 'asc' ? 1 : -1;
    const sortObj = { [sortField]: sortDir };

    const match = { status: { $ne: 'DRAFT' } };

    if (filters.customerId) match.customer_id = new mongoose.Types.ObjectId(filters.customerId);
    if (filters.status) match.status = filters.status;
    if (filters.paymentMethod) match.payment_method = filters.paymentMethod;
    if (filters.paymentStatus) match.payment_status = filters.paymentStatus;
    if (filters.dateFrom) match.sale_datetime = { $gte: new Date(filters.dateFrom) };
    if (filters.dateTo) {
        if (!match.sale_datetime) match.sale_datetime = {};
        match.sale_datetime.$lte = new Date(filters.dateTo + 'T23:59:59.999Z');
    }

    const pm = filters.paymentMethod;
    const isPendingFilter = filters.paymentStatus === 'PENDING';

    const immediateOnlyMatch = pm
        ? (['CASH', 'CARD', 'BANK'].includes(pm) ? match : { ...match, payment_method: '__SKIP__' })
        : { ...match, payment_method: { $in: ['CASH', 'CARD', 'BANK'] } };

    const creditOnlyMatch = pm
        ? (pm === 'CREDIT' ? match : { ...match, payment_method: '__SKIP__' })
        : { ...match, payment_method: 'CREDIT' };

    const [saleIds, immediateTotalsRaw, creditTotalsRaw, total] = await Promise.all([
        Sale.find(match)
            .sort(sortObj)
            .skip(skip)
            .limit(size)
            .select('_id')
            .lean(),

        Sale.aggregate([
            { $match: immediateOnlyMatch },
            {
                $group: {
                    _id: null,
                    total_revenue: { $sum: '$total_revenue' },
                    total_cost: { $sum: '$total_cost' },
                    total_profit: { $sum: '$total_profit' },
                },
            },
        ]),

        Sale.aggregate([
            { $match: creditOnlyMatch },
            {
                $lookup: {
                    from: 'payments',
                    localField: '_id',
                    foreignField: 'sale_id',
                    as: 'payments',
                },
            },
            {
                $addFields: {
                    total_paid: { $sum: '$payments.amount' },
                    payRatio: {
                        $cond: [
                            { $gt: ['$total_revenue', 0] },
                            { $divide: [{ $sum: '$payments.amount' }, '$total_revenue'] },
                            0,
                        ],
                    },
                    pendingRatio: {
                        $cond: [
                            { $gt: ['$total_revenue', 0] },
                            {
                                $divide: [
                                    { $subtract: ['$total_revenue', { $sum: '$payments.amount' }] },
                                    '$total_revenue',
                                ],
                            },
                            0,
                        ],
                    },
                },
            },
            {
                $group: {
                    _id: null,
                    total_revenue: {
                        $sum: isPendingFilter
                            ? { $subtract: ['$total_revenue', '$total_paid'] }
                            : '$total_paid',
                    },
                    total_cost: {
                        $sum: { $multiply: [isPendingFilter ? '$pendingRatio' : '$payRatio', '$total_cost'] },
                    },
                    total_profit: {
                        $sum: { $multiply: [isPendingFilter ? '$pendingRatio' : '$payRatio', '$total_profit'] },
                    },
                },
            },
        ]),

        Sale.countDocuments(match),
    ]);

    const pageIds = saleIds.map(s => s._id);

    const [salesPopulated, paidAgg] = await Promise.all([
        Sale.find({ _id: { $in: pageIds } })
            .populate('customer_id', 'customer_code name')
            .populate('created_by_user_id', 'full_name username')
            .populate('items.pack_type_id', 'pack_name weight_kg')
            .sort(sortObj)
            .lean(),

        Payment.aggregate([
            { $match: { sale_id: { $in: pageIds } } },
            { $group: { _id: '$sale_id', total_paid: { $sum: '$amount' } } },
        ]),
    ]);

    const paidMap = {};
    for (const p of paidAgg) paidMap[p._id.toString()] = p.total_paid;
    for (const s of salesPopulated) s.total_paid = paidMap[s._id.toString()] ?? 0;

    const it = immediateTotalsRaw[0] ?? { total_revenue: 0, total_cost: 0, total_profit: 0 };
    const ct = creditTotalsRaw[0] ?? { total_revenue: 0, total_cost: 0, total_profit: 0 };

    return {
        content: salesPopulated,
        page,
        size,
        totalElements: total,
        totalPages: Math.ceil(total / size),
        totals: {
            total_revenue: it.total_revenue + ct.total_revenue,
            total_cost: it.total_cost + ct.total_cost,
            total_profit: it.total_profit + ct.total_profit,
        },
    };
};

// ── WhatsApp notification on sale creation (internal, fixed number) ────────
const notifySaleCreated = async (sale) => {
  const itemLines = (sale.items || []).map(i => {
    const p = i.pack_type_id;
    const label = typeof p === 'object' ? `${p.pack_name} (${p.weight_kg}kg)` : 'Item';
    return `  • ${label} x${i.qty} = LKR ${Number(i.line_revenue).toFixed(2)}`;
  }).join('\n');

  const payLine = sale.payment_method === 'CREDIT'
    ? 'CREDIT (Payment Pending)'
    : `${sale.payment_method} (Paid)`;

  const message =
    `🧾 *New Sale Recorded*\n` +
    `📋 Sale No: ${sale.sale_no}\n` +
    `👤 Customer: ${sale.customer_id?.name || 'N/A'} (${sale.customer_id?.customer_code || ''})\n` +
    `💳 Payment: ${payLine}\n` +
    `📦 Items:\n${itemLines}\n` +
    `💰 Total: LKR ${Number(sale.total_revenue).toFixed(2)}\n` +
    `🕐 ${new Date(sale.sale_datetime).toLocaleString('en-LK')}`;

  return sendWhatsApp(message);
};

// ── Update ────────────────────────────────────────────────────────────────────

const updateSale = async (id, { customer_id, payment_method, sale_datetime, items }) => {
    if (!items || items.length === 0)
        throw Object.assign(new Error('Sale must have at least one item'), { statusCode: 422 });

    const sale = await Sale.findById(id);
    if (!sale) throw Object.assign(new Error('Sale not found'), { statusCode: 404 });
    if (sale.status === 'CANCELLED')
        throw Object.assign(new Error('Cannot edit a cancelled sale'), { statusCode: 400 });

    let total_revenue = 0, total_cost = 0;
    const newItems = [];

    for (const item of items) {
        const { pack_type_id, qty, unit_price_sold } = item;

        const unit_cost_at_sale = await costService.getLatestCost(pack_type_id);
        const { line_revenue, line_cost, line_profit } = calculateProfit(qty, unit_price_sold, unit_cost_at_sale);
        newItems.push({ pack_type_id, qty, unit_price_sold, unit_cost_at_sale, line_revenue, line_cost, line_profit });
        total_revenue += line_revenue;
        total_cost += line_cost;
    }

    const total_profit = parseFloat((total_revenue - total_cost).toFixed(2));

    // Give the old quantities back, then take the new ones. If the new ones are refused
    // (not enough stock and the setting is OFF) the old quantities are taken again.
    const refInfo = { type: 'sale_edit', ref_type: 'Sale', ref_id: sale._id, ref_no: sale.sale_no };
    const oldLines = sale.items.map(i => ({ pack_type_id: i.pack_type_id, qty: i.qty }));
    await restoreStock(oldLines, { ...refInfo, note: 'edit: old quantities returned' });

    let stock;
    try {
        stock = await deductStock(newItems, refInfo);
    } catch (err) {
        await deductStock(oldLines, { ...refInfo, allowNegative: true, note: 'edit refused: reverted' });
        throw err;
    }

    for (const ni of newItems) {
        const left = stock.after[String(ni.pack_type_id)];
        if (left !== undefined) {
            try { await triggerLowStockNotification(ni.pack_type_id, left); }
            catch (e) { console.error('[LowStock] notify error:', e.message); }
        }
    }
    sale.sold_below_stock = stock.warnings.length > 0;
    sale.stockWarnings = stock.warnings;

    const oldPaymentMethod = sale.payment_method?.toString();

    if (customer_id) sale.customer_id = customer_id;
    if (sale_datetime) sale.sale_datetime = resolveEditedSaleDatetime(sale.sale_datetime, sale_datetime);
    if (payment_method) {
        sale.payment_method = payment_method;
        if (payment_method !== oldPaymentMethod) {
            sale.payment_status = derivePaymentStatus(payment_method);
        }
    }

    sale.items = newItems;
    sale.total_revenue = total_revenue;
    sale.total_cost = total_cost;
    sale.total_profit = total_profit;

    await sale.save();

    return Sale.findById(sale._id)
        .populate('customer_id', 'name customer_code')
        .populate('created_by_user_id', 'full_name username')
        .populate('items.pack_type_id', 'pack_name weight_kg');
};

// ── Send the invoice to the customer's WhatsApp as a PDF document ──────────
// Builds the invoice PDF, uploads it to the WhatsApp Cloud API and sends it
// as a document message (or through the approved document template when the
// customer has not messaged the business in the last 24 hours). The temporary
// PDF file is deleted afterwards. Never throws for a WhatsApp failure - the
// sale itself must not fail because a message could not be delivered.
const sendInvoiceToCustomer = async (sale, customer) => {
  const phone = formatPhoneForWhatsApp(customer?.phone);
  if (!phone) {
    console.warn(`[WhatsApp] Customer ${customer?.customer_code || customer?._id} has no usable phone - skipping invoice send.`);
    return;
  }

  // Required lazily: payment.service.js is only needed here
  const paymentService = require('./payment.service');

  let outstandingBalance = 0;
  try {
    outstandingBalance = await paymentService.getCustomerTotalOutstanding(customer._id);
  } catch (err) {
    console.error('[Outstanding] Failed to compute:', err.message);
  }

  const filePath = await invoicePrinterService.buildInvoicePdf(sale, customer, { outstandingBalance });

  try {
    const pdf = await fs.promises.readFile(filePath);
    const result = await sendWhatsAppDocument(
      phone,
      pdf,
      `Invoice-${sale.sale_no}.pdf`,
      `Hi ${customer.name} 👋, your invoice for sale ${sale.sale_no} is ready. 🧾`
    );
    if (!result.success) console.error('[WhatsApp] Invoice send failed:', result.error);
  } finally {
    fs.promises.unlink(filePath).catch(() => {});
  }
};

module.exports = { getAllPaginated, getAll, getById, createSale, cancelSale, remove, updateSale, markAsPaid, notifySaleCreated, sendInvoiceToCustomer };
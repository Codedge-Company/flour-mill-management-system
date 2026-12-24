const salesService = require('../services/sales.service');
const printerService = require('../services/printer.service');
const invoicePrinterService = require('../services/invoicePrinter.service');
const InvoiceLink = require('../models/InvoiceLink');
const path = require('path');
const paymentService = require('../services/payment.service');
const advanceService = require('../services/advance.service');
const dotInvoiceService = require('../services/dotInvoice.service');
const systemConfigService = require('../services/systemConfig.service');
const customerPricing = require('../services/customerPricing.service');
const pagePermissionService = require('../services/pagePermission.service');
const RECEIPT_PRINTER_NAME = process.env.RECEIPT_PRINTER_NAME || '80 Printer Series';
const INVOICE_PRINTER_NAME = process.env.INVOICE_PRINTER_NAME || 'A4 Printer';

// ── In-memory store for one-time invoice download links ────────────────────
// token -> { filePath, filename, expiresAt }. Simple Map is fine here since
// links are short-lived (24h) and this is a single-instance server; if you
// ever run multiple instances behind a load balancer, move this to Redis
// or the DB so all instances can serve the same token.
const invoiceLinkStore = new Map();


// ── Save customer prices from the POS ──────────────────────────────────────
// Lines sent with save_price = true become the customer's special price (price formula).
// Needs the "save-customer-prices" page access. It never makes the sale fail.
async function applyPriceFlags(req, customerId) {
    const flagged = (req.body?.items || [])
        .filter(i => i && i.save_price === true)
        .map(i => ({ pack_type_id: i.pack_type_id, unit_price: i.unit_price_sold }));
    if (!flagged.length || !customerId) return null;
    try {
        const role = req.user?.role;
        const allowed = role === 'ADMIN' || (await pagePermissionService.getByRole(role)).includes('save-customer-prices');
        if (!allowed) return null;
        return await customerPricing.applyFromSale(customerId, flagged);
    } catch (err) {
        console.error('[Price] Save customer prices failed:', err.message);
        return { saved: [], errors: [{ message: err.message }] };
    }
}

exports.getAllSales = async (req, res, next) => {
    try {
        const page = parseInt(req.query.page) || 0;
        const size = parseInt(req.query.size) || 20;
        const filters = req.query;
        res.json({ success: true, data: await salesService.getAllPaginated(page, size, filters) });
    } catch (e) { next(e); }
};

exports.getSaleById = async (req, res, next) => {
    try { res.json({ success: true, data: await salesService.getById(req.params.id) }); }
    catch (e) { next(e); }
};

exports.createSale = async (req, res, next) => {
    try {
        const payload = {
            ...req.body,                       // advance_amount (optional) travels in the body
            use_default_price: req.body.use_default_price ?? false,
        };
        const sale = await salesService.createSale(payload, req.user);
        let outstandingBalance = 0;
        let advanceBalance = 0;
        try {
            const custId = sale.customer_id?._id ?? sale.customer_id;
            outstandingBalance = await paymentService.getCustomerTotalOutstanding(custId);
            advanceBalance = await advanceService.getBalance(custId);
        } catch (err) {
            console.error('[Outstanding] Failed to compute:', err.message);
        }
        // ── 3 separate thermal prints, in order: customer copy → store room slip → office/keep copy ──
        // Only when "Print receipts automatically when a sale is saved" is ON (Settings, POS & Stock).
        // When it is OFF they are printed by hand from the Print button in the sales list.
        let autoPrint = false;
        try { autoPrint = await systemConfigService.isAutoPrintEnabled(); }
        catch (err) { console.error('[Print] Could not read auto print setting:', err.message); }
        if (autoPrint) {
            (async () => {
                try {
                    await printerService.printSale(sale, 'thermal', { printerName: RECEIPT_PRINTER_NAME, outstandingBalance, advanceBalance });
                } catch (err) { console.error('[Print] Customer receipt failed:', err.message); }

                try {
                    await printerService.printStoreRoomReceipt(sale, { printerName: RECEIPT_PRINTER_NAME });
                } catch (err) { console.error('[Print] Store room receipt failed:', err.message); }

                try {
                    await printerService.printPaymentReceipt(sale, { printerName: RECEIPT_PRINTER_NAME, outstandingBalance, advanceBalance });
                } catch (err) { console.error('[Print] Payment receipt (office copy) failed:', err.message); }
            })();
        }

        if (sale.customer_id && typeof sale.customer_id === 'object') {
            invoicePrinterService.printInvoiceSilently(sale, sale.customer_id, { printerName: INVOICE_PRINTER_NAME, outstandingBalance })
                .catch(err => console.error('[Print] Invoice failed:', err.message));
        }

        // ── WhatsApp notifications ──
        salesService.notifySaleCreated(sale)
            .catch(err => console.error('[WhatsApp] Sale notify failed:', err.message));

        if (sale.customer_id && typeof sale.customer_id === 'object') {
            salesService.sendInvoiceToCustomer(sale, sale.customer_id)
                .catch(err => console.error('[WhatsApp] Invoice send to customer failed:', err.message));
        }

        const priceUpdate = await applyPriceFlags(req, req.body.customer_id);
        res.status(201).json({ success: true, data: sale, price_update: priceUpdate });
    } catch (e) {
        if (e.code === 'NO_CUSTOMER_PRICE_RULE') {
            return res.status(409).json({ success: false, code: e.code, message: e.message });
        }
        next(e);
    }
};

exports.updateSale = async (req, res, next) => {
    try {
        const sale = await salesService.updateSale(req.params.id, req.body);
        const custId = req.body.customer_id ?? sale.customer_id?._id ?? sale.customer_id;
        const priceUpdate = await applyPriceFlags(req, custId);
        res.json({ success: true, data: sale, price_update: priceUpdate });
    } catch (e) { next(e); }
};

exports.cancelSale = async (req, res, next) => {
    try { res.json({ success: true, data: await salesService.cancelSale(req.params.id) }); }
    catch (e) { next(e); }
};

exports.deleteSale = async (req, res, next) => {
    try {
        await salesService.remove(req.params.id);
        res.json({ success: true, message: 'Sale deleted permanently' });
    } catch (e) { next(e); }
};

exports.markAsPaid = async (req, res, next) => {
    try { res.json({ success: true, data: await salesService.markAsPaid(req.params.id) }); }
    catch (e) { next(e); }
};

// ── Manual reprint (used by "Print Receipt / Print Invoice" buttons) ───────
exports.reprintReceipt = async (req, res, next) => {
    try {
        const sale = await salesService.getById(req.params.id);

        let outstandingBalance = 0;
        let advanceBalance = 0;
        try {
            const custId = sale.customer_id?._id ?? sale.customer_id;
            outstandingBalance = await paymentService.getCustomerTotalOutstanding(custId);
            advanceBalance = await advanceService.getBalance(custId);
        } catch (err) {
            console.error('[Outstanding] Failed to compute:', err.message);
        }

        const result = await printerService.printSale(sale, 'thermal', {
            printerName: RECEIPT_PRINTER_NAME,
            outstandingBalance,
            advanceBalance,
        });
        res.json({ success: result.success, data: result });
    } catch (e) { next(e); }
};

exports.reprintInvoice = async (req, res, next) => {
    try {
        const sale = await salesService.getById(req.params.id);
        const customer = sale.customer_id;

        let outstandingBalance = 0;
        try {
            outstandingBalance = await paymentService.getCustomerTotalOutstanding(customer?._id ?? customer);
        } catch (err) {
            console.error('[Outstanding] Failed to compute:', err.message);
        }

        const result = await invoicePrinterService.printInvoiceSilently(sale, customer, {
            printerName: INVOICE_PRINTER_NAME,
            outstandingBalance,
        });
        res.json({ success: true, data: result });
    } catch (e) { next(e); }
};

exports.printStoreRoomReceipt = async (req, res, next) => {
    try {
        const sale = await salesService.getById(req.params.id);
        const result = await printerService.printStoreRoomReceipt(sale, { printerName: RECEIPT_PRINTER_NAME });
        res.json({ success: result.success, data: result });
    } catch (e) { next(e); }
};

exports.printDeliveryNote = async (req, res, next) => {
    try {
        const { vehicleNo } = req.body;
        if (!vehicleNo) {
            return res.status(422).json({ success: false, message: 'vehicleNo is required' });
        }
        const sale = await salesService.getById(req.params.id);
        const result = await printerService.printDeliveryNote(sale, vehicleNo, { printerName: RECEIPT_PRINTER_NAME });
        res.json({ success: result.success, data: result });
    } catch (e) { next(e); }
};

// ── Serve a generated invoice PDF by one-time token (sent via WhatsApp link) ─
exports.downloadInvoiceByToken = async (req, res) => {
    const entry = await InvoiceLink.findOne({ token: req.params.token });
    if (!entry || Date.now() > entry.expires_at.getTime()) {
        return res.status(404).send('Link expired or not found.');
    }
    const fullPath = path.join(__dirname, '../../tmp', entry.file_path);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${entry.filename}"`);
    res.sendFile(fullPath, (err) => {
        if (err) console.error('[Invoice Download] sendFile failed:', err.message);
    });
};

// ── Dot matrix invoice (Epson LQ-310) ───────────────────────────────────────
// Body: { printerName, paper: { preset: 'full'|'half'|'custom', widthMm, heightMm }, offsetXmm, offsetYmm }
const dotOptions = (req) => ({
    printerName: req.body?.printerName,
    paper: req.body?.paper,
    offsetXmm: req.body?.offsetXmm,
    offsetYmm: req.body?.offsetYmm,
});

async function loadSaleForDot(id) {
    const sale = await salesService.getById(id);
    const customer = sale.customer_id;
    let outstandingBalance = 0;
    try {
        outstandingBalance = await paymentService.getCustomerTotalOutstanding(customer?._id ?? customer);
    } catch (err) {
        console.error('[Outstanding] Failed to compute:', err.message);
    }
    return { sale, customer, outstandingBalance };
}

exports.getDotPrinters = async (req, res, next) => {
    try { res.json({ success: true, data: await dotInvoiceService.listPrinters() }); }
    catch (e) { next(e); }
};

exports.printDotInvoice = async (req, res, next) => {
    try {
        const { sale, customer, outstandingBalance } = await loadSaleForDot(req.params.id);
        const result = await dotInvoiceService.printInvoice(sale, customer, { ...dotOptions(req), outstandingBalance });
        res.json({ success: true, data: result });
    } catch (e) { next(e); }
};

exports.previewDotInvoice = async (req, res, next) => {
    try {
        const { sale, customer, outstandingBalance } = await loadSaleForDot(req.params.id);
        res.json({ success: true, data: await dotInvoiceService.previewInvoice(sale, customer, { ...dotOptions(req), outstandingBalance }) });
    } catch (e) { next(e); }
};

exports.printDotTest = async (req, res, next) => {
    try { res.json({ success: true, data: await dotInvoiceService.printTestPage(dotOptions(req)) }); }
    catch (e) { next(e); }
};

exports.previewDotTest = async (req, res, next) => {
    try { res.json({ success: true, data: await dotInvoiceService.previewTestPage(dotOptions(req)) }); }
    catch (e) { next(e); }
};

exports.getDotLogo = async (req, res, next) => {
    try { res.json({ success: true, data: await dotInvoiceService.getLogoInfo() }); }
    catch (e) { next(e); }
};

exports.saveDotLogo = async (req, res, next) => {
    try {
        const userId = req.user?._id ?? req.user?.id ?? null;
        res.json({ success: true, data: await dotInvoiceService.setLogo(req.body?.dataUrl, userId) });
    } catch (e) { next(e); }
};

exports.deleteDotLogo = async (req, res, next) => {
    try {
        const userId = req.user?._id ?? req.user?.id ?? null;
        res.json({ success: true, data: await dotInvoiceService.clearLogo(userId) });
    } catch (e) { next(e); }
};
